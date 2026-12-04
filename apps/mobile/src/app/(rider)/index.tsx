/**
 * Where are you going?
 *
 * The whole app is this one question, and the design answers it map-first: she
 * sees where she is standing before she is asked anything. The sheet is pulled
 * up over the map so the two read as one surface rather than as a page that
 * happens to start with a picture.
 *
 * Everything below the question exists to make answering it one tap:
 *
 *   the places she always goes, priced, straight from her own history
 *   every other zone underneath, for a trip she has not taken before
 *
 * The fare sits on the row before she commits to anything. That is the product:
 * a fixed price she can see standing at the junction, rather than a number
 * argued about on arrival.
 */

import { useCallback, useEffect, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import * as Location from "expo-location";
import { BriefcaseIcon, ClockIcon, CrosshairIcon, HouseIcon, ListIcon, MagnifyingGlassIcon, MapPinIcon } from "@/ui/icons";
import { ApiError } from "@/api/client";
import {
  demand,
  fares,
  geo,
  trips,
  type Landmark,
  type Repeat,
  type Resolved,
  type Zone,
  places as savedPlaces,
  type PlaceKind,
  type SavedPlace,
} from "@/api/rider";
import { findMe, type Fix } from "@/ui/position";
import { Appear } from "@/ui/motion";
import { MapButton, MapPanel, MapPill, Sheet } from "@/ui/map";
import { canPickOnMap } from "@/ui/map-picker";
import { setPickedPickup, usePickedPickup } from "@/ui/picked";
import { ServiceNotice } from "@/ui/notice";
import { BackToRide } from "@/ui/back-to-ride";
import { S } from "@/content/strings";
import { plural, useT, type Phrase } from "@/ui/i18n";
import { palette, radius, space, touch, type, xaf } from "@/theme";

const c = palette("light");

/** The canvas gives the map roughly 55% of a 844pt screen. */
const MAP_HEIGHT = 470;


/**
 * Metres to the nearest taxi, as minutes she can plan on. Town driving on
 * Buea's hills averages about 18 km/h door to door; never "0 min".
 */
function minutesAway(m: number): number {
  return Math.max(1, Math.round(m / 300));
}

export default function Book() {
  const router = useRouter();
  // Signing out moved to the account screen; nothing here needs the session.
  const insets = useSafeAreaInsets();
  const t = useT();

  const [fix, setFix] = useState<Fix | null>(null);
  const [here, setHere] = useState<Resolved | null>(null);
  const [repeats, setRepeats] = useState<Repeat[]>([]);
  const [zones, setZones] = useState<Zone[]>([]);
  const [nearby, setNearby] = useState<number | null>(null);
  /** How far the nearest free taxi is, in metres — turned into minutes on the pill. */
  const [nearestM, setNearestM] = useState<number | null>(null);
  /** Home and Work, if she has set them. */
  const [shortcuts, setShortcuts] = useState<SavedPlace[]>([]);
  /**
   * What every destination costs from where she is standing.
   *
   * Keyed by zone code. The whole argument for this app over the roadside is
   * a price she can see before she gets in, and until this was fetched she
   * could see one only for places she had already been.
   */
  const [priced, setPriced] = useState<Record<string, number>>({});
  const [error, setError] = useState<Phrase | null>(null);
  const [locating, setLocating] = useState(true);
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  /**
   * Find her, then find out what that place is called.
   *
   * Asked at the moment it is needed rather than at startup, where a
   * permission sheet before she has seen the app reads as a demand.
   */
  const locate = useCallback(async () => {
    setLocating(true);
    setError(null);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        setError(S.home.needLocation);
        return;
      }
      const next = await findMe();
      if (!next) {
        setError(S.home.turnOnLocation);
        return;
      }
      setFix(next);

      // Three independent answers. One failing must not blank the other two —
      // she can still book without knowing how many taxis are around.
      const [place, repeat, count] = await Promise.allSettled([
        geo.resolve(next.lat, next.lng),
        trips.repeats(next.lat, next.lng),
        demand.nearby(next.lat, next.lng),
      ]);
      if (place.status === "fulfilled") {
        setHere(place.value);
        // One request for the whole list, once we know which zone she is in.
        // A price missing is a row without a number, never a blocked screen.
        void fares
          .from(place.value.zone.code)
          .then((r) =>
            setPriced(Object.fromEntries(r.destinations.map((d) => [d.code, d.priceXaf]))),
          )
          .catch(() => undefined);
      }
      if (repeat.status === "fulfilled") setRepeats(repeat.value.repeats);
      if (count.status === "fulfilled") {
        setNearby(count.value.driversNearby);
        setNearestM(count.value.nearestDriverM);
      }
      if (place.status === "rejected") {
        setError(
          place.reason instanceof ApiError && place.reason.offline
            ? S.home.offlinePullDown
            : S.home.whereAreYou,
        );
      }
    } catch {
      setError(S.home.pullDown);
    } finally {
      setLocating(false);
    }
  }, []);

  useEffect(() => {
    void locate();
  }, [locate]);

  // The full list never changes during a session and is not worth re-fetching.
  useEffect(() => {
    void geo
      .zones()
      .then((r) => setZones(r.zones))
      .catch(() => undefined);
  }, []);

  /**
   * Where the taxi comes: the spot she set on the map, if she set one, and
   * otherwise where the phone says she is. Everything below — prices, the
   * taxi count, the booking — follows this, not the raw GPS.
   */
  const manual = usePickedPickup();
  const pickup: Fix | null = manual ? { lat: manual.lat, lng: manual.lng } : fix;
  const pickupLabel = manual?.label ?? here?.label ?? null;
  const pickupZone = manual?.zone.code ?? here?.zone.code;
  /** Whether "Choose on the map" heads the list — the rows under it need a rule. */
  const mapRow = canPickOnMap && !!pickup;

  // A pickup set on the map prices the list from there, not from the GPS.
  useEffect(() => {
    if (!manual) return;
    setError(null);
    void fares
      .from(manual.zone.code)
      .then((r) => setPriced(Object.fromEntries(r.destinations.map((d) => [d.code, d.priceXaf]))))
      .catch(() => undefined);
    void demand
      .nearby(manual.lat, manual.lng)
      .then((r) => {
        setNearby(r.driversNearby);
        setNearestM(r.nearestDriverM);
      })
      .catch(() => undefined);
  }, [manual]);

  // Coming back from a finished trip should not show a stale taxi count.
  useFocusEffect(
    useCallback(() => {
      if (pickup) void demand.nearby(pickup.lat, pickup.lng).then((r) => {
        setNearby(r.driversNearby);
        setNearestM(r.nearestDriverM);
      }).catch(() => undefined);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pickup?.lat, pickup?.lng]),
  );

  // Home and Work: read each time she comes back, since setting one is
  // another screen.
  useFocusEffect(
    useCallback(() => {
      void savedPlaces
        .mine()
        .then((r) => setShortcuts(r.places))
        .catch(() => undefined);
    }, []),
  );

  /** A shortcut set: book to it. Not set yet: go and set it on the map. */
  function goToShortcut(kind: PlaceKind) {
    const place = shortcuts.find((p) => p.kind === kind);
    if (!place) {
      setShortcut(kind);
      return;
    }
    if (!pickup) return;
    router.push({
      pathname: "/(rider)/confirm",
      params: {
        toZone: place.zone.code,
        toName: place.label,
        dropLat: String(place.lat),
        dropLng: String(place.lng),
        fromName: pickupLabel ?? "",
        lat: String(pickup.lat),
        lng: String(pickup.lng),
      },
    });
  }

  function setShortcut(kind: PlaceKind) {
    const place = shortcuts.find((p) => p.kind === kind);
    const start = place ?? pickup;
    router.push({
      pathname: "/(rider)/pick",
      params: {
        mode: "save",
        kind,
        ...(start ? { startLat: String(start.lat), startLng: String(start.lng) } : {}),
      },
    });
  }

  /** Back to the phone's own position: forget a pickup set on the map. */
  function backToMyPosition() {
    setPickedPickup(null);
    void locate();
  }

  function setPickupOnMap() {
    router.push({
      pathname: "/(rider)/pick",
      params: {
        mode: "pickup",
        ...(pickup ? { startLat: String(pickup.lat), startLng: String(pickup.lng) } : {}),
      },
    });
  }

  function chooseOnMap() {
    if (!pickup) return;
    router.push({
      pathname: "/(rider)/pick",
      params: {
        mode: "drop",
        startLat: String(pickup.lat),
        startLng: String(pickup.lng),
        fromLat: String(pickup.lat),
        fromLng: String(pickup.lng),
        fromName: pickupLabel ?? "",
      },
    });
  }

  function choose(zoneCode: string, label: string) {
    if (!pickup) return;
    // The pickup name travels with the tap. The quote answers in zone codes,
    // and "MILE16" is not what she calls the place she is standing in.
    router.push({
      pathname: "/(rider)/confirm",
      params: {
        toZone: zoneCode,
        toName: label,
        fromName: pickupLabel ?? "",
        lat: String(pickup.lat),
        lng: String(pickup.lng),
      },
    });
  }

  /**
   * Named places, from the gazetteer.
   *
   * The fourteen zones are coarse: somebody typing "Checkpoint" means a
   * junction inside Molyko, not Molyko itself. `/geo/search` matches landmark
   * names and their aliases — what people actually say — and that is the
   * reason the gazetteer exists at all.
   *
   * Debounced, because this is a search field on a connection paid for by the
   * megabyte: a request per keystroke would be several requests per word.
   */
  const [places, setPlaces] = useState<Landmark[]>([]);

  useEffect(() => {
    const term = query.trim();
    if (term.length < 2) {
      setPlaces([]);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      void geo
        .search(term)
        .then((r) => alive && setPlaces(r.results))
        .catch(() => undefined);
    }, 280);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query]);

  const q = query.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(q);

  /** Her own places first, then everywhere else — both narrowed by the search. */
  const shownRepeats = repeats.filter((r) => !q || matches(r.label) || matches(r.name));
  const shown = zones.filter(
    (z) =>
      z.code !== pickupZone &&
      !repeats.some((r) => r.zone === z.code) &&
      (!q || matches(z.name) || matches(z.town)),
  );
  const nothingMatched =
    q.length > 0 && shownRepeats.length === 0 && shown.length === 0 && places.length === 0;

  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={{ paddingBottom: insets.bottom + space.xl }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            setPickedPickup(null);
            await locate();
            setRefreshing(false);
          }}
          tintColor={c.action}
          progressViewOffset={insets.top}
        />
      }
    >
      {/*
        No scattered taxi pins.
        
        They stood for "some taxis, nearby" and the API only ever gives a
        count, never positions — so they were decoration standing in for a
        fact. The pill above says the honest thing, and says it in words.
      */}
      <MapPanel height={MAP_HEIGHT} here={pickup}>
        <View style={[styles.mapTop, { top: insets.top + space.sm }]}>
          {/*
            This used to sign her out in one tap, from a button that looked
            like a menu. Now it opens the account, where signing out is a
            deliberate act rather than a mis-tap on the way to booking.
          */}
          <Pressable
            onPress={() => router.push("/profile")}
            accessibilityRole="button"
            accessibilityLabel={t(S.home.account)}
            style={({ pressed }) => [pressed && styles.pressed]}
          >
            <MapButton>
              <ListIcon size={22} color={c.ink} />
            </MapButton>
          </Pressable>

          {nearby !== null ? (
            <MapPill>
              <View style={[styles.liveDot, nearby === 0 && styles.liveDotOff]} />
              <Text style={styles.pillText}>
                {nearby === 0
                  ? t(S.home.noTaxis)
                  : t(plural(nearby, S.home.oneTaxi, S.home.manyTaxis), { n: nearby })}
                {nearby > 0 && nearestM !== null ? ` · ${t(S.home.nearestMin, { n: minutesAway(nearestM) })}` : ""}
              </Text>
            </MapPill>
          ) : null}
        </View>

        <Pressable
          onPress={backToMyPosition}
          accessibilityRole="button"
          accessibilityLabel={t(S.home.recentre)}
          style={({ pressed }) => [styles.recentre, pressed && styles.pressed]}
        >
          <MapButton>
            <CrosshairIcon size={22} color={c.action} />
          </MapButton>
        </Pressable>
      </MapPanel>

      <Sheet>
        <ServiceNotice />
        <BackToRide side="rider" />
        <Text style={styles.question}>{t(S.home.where)}</Text>

        {/*
          A real filter, not a dead control.
          
          Two things at once: it narrows the zones already on the device, and
          it asks the gazetteer for named places — junctions, motor parks, the
          university gate — which is what somebody actually types.
        */}
        <View style={[styles.search, query ? styles.searchOn : null]}>
          <MagnifyingGlassIcon size={20} color={query ? c.actionText : c.muted} />
          <TextInput
            style={styles.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder={t(S.home.search)}
            placeholderTextColor={c.muted}
            accessibilityLabel={t(S.home.search)}
            returnKeyType="search"
            autoCorrect={false}
          />
        </View>

        {/*
          Home and Work, one tap away — or one tap from being set. Hidden while
          she types: the search list is the answer then.
        */}
        {!q && canPickOnMap ? (
          <View style={styles.shortcuts}>
            {(["HOME", "WORK"] as PlaceKind[]).map((kind) => {
              const place = shortcuts.find((p) => p.kind === kind);
              const name = t(kind === "HOME" ? S.home.home : S.home.work);
              return (
                <Pressable
                  key={kind}
                  onPress={() => goToShortcut(kind)}
                  onLongPress={() => setShortcut(kind)}
                  disabled={!!place && !pickup}
                  accessibilityRole="button"
                  accessibilityLabel={place ? t(S.home.rideTo, { place: name }) : t(S.home.addPlace, { place: name })}
                  accessibilityHint={place ? t(S.home.holdToChange) : undefined}
                  style={({ pressed }) => [styles.shortcut, pressed && styles.rowPressed]}
                >
                  <View style={[styles.shortcutIcon, !place && styles.shortcutIconEmpty]}>
                    {kind === "HOME" ? (
                      <HouseIcon size={18} color={c.actionText} weight="fill" />
                    ) : (
                      <BriefcaseIcon size={18} color={c.actionText} weight="fill" />
                    )}
                  </View>
                  <View style={styles.grow}>
                    <Text style={styles.shortcutName}>{name}</Text>
                    <Text style={styles.shortcutSub} numberOfLines={1}>
                      {place ? place.label : t(S.home.tapToSet)}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {/*
          Where the taxi will come, and a way to move it. GPS indoors can be a
          block out, and she may be booking for a gate she will walk to.
        */}
        {pickupLabel ? (
          <View style={styles.pickupRow}>
            <View style={styles.pickupDot} />
            <Text style={styles.pickupText} numberOfLines={1}>
              {t(S.home.pickupFrom, { place: pickupLabel })}
            </Text>
            {canPickOnMap ? (
              <Pressable
                onPress={setPickupOnMap}
                accessibilityRole="button"
                accessibilityLabel={t(S.home.changePickup)}
                hitSlop={12}
                style={({ pressed }) => [pressed && styles.pressed]}
              >
                <Text style={styles.pickupChange}>{t(S.home.change)}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {error && !manual ? <Text style={styles.error}>{t(error)}</Text> : null}

        {/* No GPS, no booking — unless she can say where she is on the map. */}
        {error && !manual && canPickOnMap ? (
          <Pressable
            onPress={setPickupOnMap}
            accessibilityRole="button"
            style={({ pressed }) => [styles.setPickup, pressed && styles.pressed]}
          >
            <MapPinIcon size={20} color={c.actionText} />
            <Text style={styles.setPickupLabel}>{t(S.home.setPickupOnMap)}</Text>
          </Pressable>
        ) : null}

        <View style={styles.list}>
          {/*
            For the place the list does not have. First, because a rider who
            has already scrolled past every zone without finding it should not
            have to scroll back up to discover this exists.
          */}
          {canPickOnMap && pickup ? (
            <Pressable
              onPress={chooseOnMap}
              accessibilityRole="button"
              style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
            >
              <View style={[styles.tile, styles.tilePlain]}>
                <MapPinIcon size={20} color={c.actionText} />
              </View>
              <View style={styles.grow}>
                <Text style={styles.rowPlace} numberOfLines={1}>
                  {t(S.home.chooseOnMap)}
                </Text>
                <Text style={styles.rowSub}>{t(S.home.chooseOnMapWhy)}</Text>
              </View>
            </Pressable>
          ) : null}

          {shownRepeats.map((r, i) => (
            <Appear key={r.zone} index={i}>
              <Pressable
                onPress={() => choose(r.zone, r.label)}
                disabled={!pickup}
                accessibilityRole="button"
                accessibilityLabel={t(S.home.placeAndFare, { place: r.label, n: r.priceXaf })}
                style={({ pressed }) => [styles.row, (i > 0 || mapRow) && styles.rowRuled, pressed && styles.rowPressed]}
              >
                {/* First repeat is the one she uses most — the teal tile. */}
                <View style={[styles.tile, i === 0 ? styles.tileHome : styles.tileRecent]}>
                  {i === 0 ? (
                    <HouseIcon size={20} color={c.actionText} />
                  ) : (
                    <ClockIcon size={20} color={c.hill} />
                  )}
                </View>
                <View style={styles.grow}>
                  <Text style={styles.rowPlace} numberOfLines={1}>
                    {r.label}
                  </Text>
                  <Text style={styles.rowSub}>
                    {t(plural(r.tripCount, S.home.onceBefore, S.home.manyBefore), { n: r.tripCount })}
                    {r.hillFare ? ` · ${t(S.home.upTheHill)}` : ""}
                  </Text>
                </View>
                <Text style={styles.rowFare}>{xaf(r.priceXaf)}</Text>
              </Pressable>
            </Appear>
          ))}

          {/*
            Named places first.

            She typed something, so the specific answer belongs above the broad
            one: "Mile 17 Motor Park" before "Mile 17". The zone still follows,
            because sometimes the whole neighbourhood is what she meant.
          */}
          {places.map((p, i) => (
            <Appear key={`${p.zone}-${p.name}`} index={shownRepeats.length + i}>
              <Pressable
                onPress={() => choose(p.zone, p.name)}
                disabled={!pickup}
                accessibilityRole="button"
                accessibilityLabel={
                  priced[p.zone] === undefined
                    ? t(S.home.goTo, { place: p.name })
                    : t(S.home.goToFor, { place: p.name, n: priced[p.zone] })
                }
                style={({ pressed }) => [
                  styles.row,
                  (i > 0 || shownRepeats.length > 0 || mapRow) && styles.rowRuled,
                  pressed && styles.rowPressed,
                ]}
              >
                <View style={[styles.tile, styles.tilePlain]}>
                  <MagnifyingGlassIcon size={20} color={c.actionText} />
                </View>
                <View style={styles.grow}>
                  <Text style={styles.rowPlace} numberOfLines={1}>
                    {p.name}
                  </Text>
                  {/* The zone it sits in, unless the landmark is named after it. */}
                  {p.zoneName.trim().toLowerCase() !== p.name.trim().toLowerCase() ? (
                    <Text style={styles.rowSub}>{p.zoneName}</Text>
                  ) : null}
                </View>
                {priced[p.zone] !== undefined ? (
                  <Text style={styles.rowFare}>{xaf(priced[p.zone]!)}</Text>
                ) : null}
              </Pressable>
            </Appear>
          ))}

          {shown.map((z, i) => {
            const ruled = i > 0 || mapRow || shownRepeats.length > 0 || places.length > 0;
            return (
              <Appear key={z.code} index={shownRepeats.length + places.length + i}>
                <Pressable
                  onPress={() => choose(z.code, z.name)}
                  disabled={!pickup}
                  accessibilityRole="button"
                  accessibilityLabel={
                    priced[z.code] === undefined
                      ? t(S.home.goTo, { place: z.name })
                      : t(S.home.goToFor, { place: z.name, n: priced[z.code] })
                  }
                  style={({ pressed }) => [styles.row, ruled && styles.rowRuled, pressed && styles.rowPressed]}
                >
                  <View style={[styles.tile, styles.tilePlain]}>
                    <ClockIcon size={20} color={c.muted} />
                  </View>
                  <View style={styles.grow}>
                    <Text style={styles.rowPlace} numberOfLines={1}>
                      {z.name}
                    </Text>
                    {/* Mutengene is its own town, so its subtitle would just
                        repeat its name. A line that says nothing is worse
                        than no line. */}
                    {z.town.trim().toLowerCase() !== z.name.trim().toLowerCase() ? (
                      <Text style={styles.rowSub}>{z.town}</Text>
                    ) : null}
                  </View>
                  {priced[z.code] !== undefined ? (
                    <Text style={styles.rowFare}>{xaf(priced[z.code]!)}</Text>
                  ) : null}
                </Pressable>
              </Appear>
            );
          })}
          {nothingMatched ? (
            <Text style={styles.empty}>{t(S.home.noMatch)} &ldquo;{query.trim()}&rdquo;.</Text>
          ) : null}
        </View>

        {/*
          The way in to driving.

          One app serves both sides, so this is the only place a taxi man finds
          out the app wants him too. It sits under the places rather than over
          them — somebody who opened the app is going somewhere, and the offer
          to come and work can wait until they have stopped typing.
        */}
        {q.length === 0 ? (
          <Pressable
            onPress={() => router.push("/apply")}
            accessibilityRole="button"
            style={styles.drive}
          >
            <View style={{ flex: 1 }}>
              <Text style={styles.driveTitle}>{t(S.home.driveWithUs)}</Text>
              <Text style={styles.driveLine}>{t(S.home.driveWithUsWhy)}</Text>
            </View>
          </Pressable>
        ) : null}
      </Sheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: c.paper },

  drive: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    marginTop: space.md,
    minHeight: touch.min,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: c.actionTint,
    borderWidth: 1,
    borderColor: c.actionTintEdge,
  },
  driveTitle: { ...type.bodyStrong, color: c.actionText },
  driveLine: { ...type.secondary, marginTop: 2, color: c.inkSoft },

  grow: { flexGrow: 1, flexShrink: 1 },
  pressed: { opacity: 0.7 },

  mapTop: {
    position: "absolute",
    left: space.lg,
    right: space.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
  },
  liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.actionBright },
  liveDotOff: { backgroundColor: c.lineStrong },
  pillText: { ...type.secondaryStrong, color: c.ink },

  shortcuts: { flexDirection: "row", gap: space.sm, marginTop: space.md },
  shortcut: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    minHeight: touch.min,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: c.card,
    borderWidth: 1,
    borderColor: c.line,
  },
  shortcutIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: c.actionTint,
    alignItems: "center",
    justifyContent: "center",
  },
  shortcutIconEmpty: { backgroundColor: c.fill },
  shortcutName: { ...type.secondaryStrong, color: c.ink },
  shortcutSub: { ...type.secondary, fontSize: 12, color: c.muted },

  recentre: { position: "absolute", right: space.lg, bottom: space.xl + space.lg },

  question: { ...type.titleSmall, color: c.ink, marginBottom: space.md },

  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 56,
    paddingHorizontal: space.lg,
    borderRadius: radius.md,
    backgroundColor: c.card,
    borderWidth: 1.5,
    borderColor: c.controlEdge,
  },
  searchOn: { borderColor: c.actionBright },
  searchInput: { ...type.body, color: c.ink, flexGrow: 1, flexShrink: 1, paddingVertical: 0 },
  empty: { ...type.bodyPlain, color: c.muted, paddingVertical: space.lg },

  error: { ...type.secondary, color: c.danger, marginTop: space.sm },

  /* Where the taxi will come. Small: it is a fact to check, not a question. */
  pickupRow: { flexDirection: "row", alignItems: "center", gap: space.sm, marginTop: space.md },
  pickupDot: { width: 10, height: 10, borderRadius: 5, borderWidth: 3, borderColor: c.action },
  pickupText: { ...type.secondary, color: c.inkSoft, flexShrink: 1 },
  pickupChange: { ...type.secondaryStrong, color: c.actionText },

  setPickup: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    alignSelf: "flex-start",
    minHeight: touch.min,
    marginTop: space.sm,
  },
  setPickupLabel: { ...type.secondaryStrong, color: c.actionText },

  list: { marginTop: space.md },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: touch.min + space.md,
    paddingVertical: space.md,
  },
  /* A hairline between rows, not a border around each. The list is one thing. */
  rowRuled: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.line },
  rowPressed: { opacity: 0.6 },

  /* The tinted rounded square that leads every row — the canvas's signature. */
  tile: { width: 40, height: 40, borderRadius: radius.sm, alignItems: "center", justifyContent: "center" },
  tileHome: { backgroundColor: c.actionTint },
  tileRecent: { backgroundColor: c.amberTint },
  tilePlain: { backgroundColor: c.fill },

  rowPlace: { ...type.bodyStrong, color: c.ink },
  rowSub: { ...type.secondary, color: c.muted },
  rowFare: { ...type.fareSmall, color: c.ink, fontVariant: ["tabular-nums"] },
});
