/**
 * Confirm your ride.
 *
 * The route drawn on the map, then three things stacked under it: where she is
 * going, what it costs, and how she will pay. The fare card is the one dark
 * surface in the whole app — deep teal, white numerals — because this screen
 * exists to make one number impossible to miss, and to promise it will not
 * move. Everything else on the page is quiet so that card can be loud.
 *
 * Payment is a three-up row of tiles rather than a list. Three options that
 * differ only in name are a choice, not a sequence, and a row says so in less
 * vertical space than three rows of the same information.
 *
 * The helmet chip from the original artboards is deliberately gone: it was a
 * moto question and Buea runs taxis. "Woman driver" stays — that one is about
 * who is driving, not what he is driving.
 */

import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  CaretLeftIcon,
  CarIcon,
  MotorcycleIcon,
  CheckIcon,
  CircleIcon,
  DeviceMobileIcon,
  GiftIcon,
  MountainsIcon,
  UserCircleIcon,
  WalletIcon,
} from "@/ui/icons";
import { ApiError } from "@/api/client";
import { fares, geo, trips, type PaymentMethod, type Quote, type RouteInfo, type VehicleType } from "@/api/rider";
import { rides } from "@/api/session";
import { MapButton, MapPanel, Sheet } from "@/ui/map";
import { canPickOnMap } from "@/ui/map-picker";
import {
  clearPickedStops,
  MAX_STOPS,
  removePickedStop,
  setPickedPickup,
  usePickedPickup,
  usePickedStops,
} from "@/ui/picked";
import { S } from "@/content/strings";
import { openingRide } from "@/ui/back-to-ride";
import { useT, type Phrase } from "@/ui/i18n";
import { palette, radius, space, touch, type, xaf } from "@/theme";

const c = palette("light");

/** Shorter than the booking map: the route matters, the surroundings do not. */
const MAP_HEIGHT = 268;

/** How long to wait before asking for the fare again after a network failure. */
const QUOTE_RETRY_MS = 4000;

/** The API's limit on the pickup note. */
const PICKUP_NOTE_MAX = 100;

/** The three rails, in the words printed on the kiosks. */
const PAYMENTS: { key: PaymentMethod; label: Phrase }[] = [
  { key: "CASH", label: S.confirm.cash },
  { key: "MOMO", label: S.confirm.momo },
  { key: "ORANGE_MONEY", label: S.confirm.orange },
];

function errorFor(err: unknown): Phrase {
  if (!(err instanceof ApiError)) return S.confirm.didNotWork;
  switch (err.code) {
    case "offline":
      return S.confirm.offline;
    case "no_fare":
    case "zone_not_found":
      return S.confirm.noFare;
    case "trip_in_progress":
      return S.confirm.alreadyRiding;
    case "rate_limited":
      return S.confirm.rateLimited;
    case "moto_not_here":
      return S.confirm.motoNotHere;
    case "outside_service_area":
      return S.confirm.outsideArea;
    case "bad_passenger_phone":
      return S.confirm.badPassengerPhone;
    default:
      return S.confirm.didNotWork;
  }
}

export default function Confirm() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const t = useT();
  const params = useLocalSearchParams<{
    toZone: string;
    toName: string;
    fromName: string;
    lat: string;
    lng: string;
    /** Present when she chose the drop-off on the map. */
    dropLat?: string;
    dropLng?: string;
  }>();
  const { toZone, toName, dropLat, dropLng } = params;

  /**
   * Where the taxi comes. Moved on the map from this screen or from home, the
   * map wins over what was passed in — and the fare is asked again from there.
   */
  const manual = usePickedPickup();
  const lat = manual ? String(manual.lat) : params.lat;
  const lng = manual ? String(manual.lng) : params.lng;
  const fromName = manual ? manual.label : params.fromName;

  /** "Blue gate behind the church" — read by the driver before he accepts. */
  const [note, setNote] = useState("");
  /**
   * A ride for somebody else. The driver looks for, and calls, this person;
   * she still pays and follows the ride from her phone.
   */
  const [forOther, setForOther] = useState(false);
  const [otherName, setOtherName] = useState("");
  const [otherPhone, setOtherPhone] = useState("");
  const otherReady = !forOther || (otherName.trim().length >= 2 && otherPhone.replace(/\D/g, "").length >= 8);

  /** Stops on the way, chosen on the map, in order — priced into the fare. */
  const pickedStops = usePickedStops();
  const stopsKey = pickedStops.map((s) => `${s.lat},${s.lng}`).join(";");

  function addStop() {
    router.push({
      pathname: "/(rider)/pick",
      params: { mode: "stop", ...(lat && lng ? { startLat: lat, startLng: lng } : {}) },
    });
  }

  function changePickup() {
    router.push({
      pathname: "/(rider)/pick",
      params: { mode: "pickup", ...(lat && lng ? { startLat: lat, startLng: lng } : {}) },
    });
  }

  const [quote, setQuote] = useState<Quote | null>(null);
  const [payment, setPayment] = useState<PaymentMethod>("CASH");

  /**
   * Taxi or moto. Buea runs on taxis; the moto choice appears only where both
   * ends of the ride are zones where bikes run (MOTO_ZONES on the server).
   */
  const [vehicle, setVehicle] = useState<VehicleType>("CAR");
  const [motoZones, setMotoZones] = useState<Set<string>>(new Set());
  useEffect(() => {
    void geo
      .zones()
      .then((r) => setMotoZones(new Set(r.zones.filter((z) => z.moto).map((z) => z.code))))
      .catch(() => undefined);
  }, []);
  const [womanDriverOnly, setWomanDriverOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Phrase | null>(null);

  /**
   * The fare, and keep asking until it comes.
   *
   * It used to be asked for once. One dropped request — a bar of signal lost
   * on the Soppo climb — left the price spinning and "Find me a taxi" greyed
   * out for good, with nothing to press but Back. A network failure now tries
   * again on its own; any other refusal (a zone with no fare, say) is an
   * answer, and is shown rather than repeated.
   */
  useEffect(() => {
    if (!toZone || !lat || !lng) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = async () => {
      try {
        const fresh = await fares.quote({
          fromLat: Number(lat),
          fromLng: Number(lng),
          toZone,
          vehicleType: vehicle,
          stops: pickedStops,
        });
        if (!alive) return;
        setQuote(fresh);
        setError(null);
      } catch (err) {
        if (!alive) return;
        setError(errorFor(err));
        if (err instanceof ApiError && err.offline) timer = setTimeout(() => void attempt(), QUOTE_RETRY_MS);
      }
    };
    void attempt();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toZone, lat, lng, vehicle, stopsKey]);

  const motoOffered =
    !!quote && motoZones.has(quote.fromZoneCode) && motoZones.has(quote.toZoneCode);

  /**
   * The road she is about to pay for, before she books: drawn on the map, and
   * how long and how far. To the point she picked on the map, or to the
   * middle of the zone she chose from the list.
   */
  const dropPoint =
    dropLat && dropLng ? { lat: Number(dropLat), lng: Number(dropLng) } : (quote?.toCentroid ?? null);
  const [preview, setPreview] = useState<RouteInfo | null>(null);
  useEffect(() => {
    if (!lat || !lng || !dropPoint) return;
    let alive = true;
    void geo
      .route({ lat: Number(lat), lng: Number(lng) }, dropPoint, pickedStops)
      .then((r) => alive && setPreview(r))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lng, dropPoint?.lat, dropPoint?.lng, stopsKey]);

  async function book() {
    if (!toZone || !lat || !lng) return;
    setBusy(true);
    setError(null);
    try {
      const trip = await trips.book({
        pickupLat: Number(lat),
        pickupLng: Number(lng),
        // A pickup set on the map already has its words ("Near the Malingo
        // junction"); otherwise the server names it, as before.
        ...(manual ? { pickupLabel: manual.label } : {}),
        ...(note.trim() ? { pickupNote: note.trim() } : {}),
        ...(forOther ? { passenger: { name: otherName.trim(), phone: otherPhone.trim() } } : {}),
        toZone,
        // A drop-off chosen on the map is a point, not a zone's middle.
        ...(dropLat && dropLng
          ? { dropLat: Number(dropLat), dropLng: Number(dropLng), dropLabel: toName }
          : {}),
        ...(pickedStops.length
          ? { stops: pickedStops.map((s) => ({ lat: s.lat, lng: s.lng, label: s.label })) }
          : {}),
        paymentMethod: payment,
        // A moto carries a second rider, so it must carry a second helmet:
        // only drivers who said they have one are offered the ride.
        ...(vehicle === "MOTO" ? { vehicleType: "MOTO" as const, needsHelmet: true } : {}),
        womanDriverOnly,
      });
      // Booked: the next ride starts from wherever she is then, not from here.
      setPickedPickup(null);
      clearPickedStops();
      openingRide(trip.id);
      router.replace({ pathname: "/(rider)/trip/[id]", params: { id: trip.id } });
    } catch (err) {
      // She has a ride running already — take her to it, rather than telling
      // her so and leaving her with no way to reach it.
      if (err instanceof ApiError && err.code === "trip_in_progress") {
        const running = await rides.current("rider").catch(() => null);
        if (running?.trip) {
          openingRide(running.trip.id);
          router.replace({ pathname: "/(rider)/trip/[id]", params: { id: running.trip.id } });
          return;
        }
      }
      setError(errorFor(err));
      setBusy(false);
    }
  }

  // Her own money off — a first ride, or a friend's invite — comes off a
  // phone-paid ride only. Fako pays it to the driver; his fare is unchanged.
  const discount = quote?.discount ?? null;
  const price = quote
    ? payment === "CASH"
      ? quote.priceXaf
      : quote.mobilePriceXaf - (discount?.xaf ?? 0)
    : null;
  const saving = quote ? quote.priceXaf - quote.mobilePriceXaf : 0;
  const phoneSaving = saving + (discount?.xaf ?? 0);

  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={{ paddingBottom: insets.bottom + space.xl }}
      keyboardShouldPersistTaps="handled"
    >
      <MapPanel
        height={MAP_HEIGHT}
        // Where she is being picked up: the home screen already resolved it
        // and passed it through, so there is no second trip to the GPS here.
        here={lat && lng ? { lat: Number(lat), lng: Number(lng) } : null}
        // Where she is going, and the road there once the routing answers.
        destination={dropPoint}
        route={preview?.line}
        sketch={{ here: { x: 0.2, y: 0.25 }, driver: { x: 0.76, y: 0.76 } }}
      >
        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel={t(S.confirm.back)}
          style={({ pressed }) => [styles.back, { top: insets.top + space.sm }, pressed && styles.pressed]}
        >
          <MapButton>
            <CaretLeftIcon size={22} color={c.ink} />
          </MapButton>
        </Pressable>
      </MapPanel>

      <Sheet handle={false}>
        {/* The journey as one object: two stops joined by a short rule. */}
        <View style={styles.route}>
          {/* The pickup is a button where the map can move it. */}
          <Pressable
            onPress={changePickup}
            disabled={!canPickOnMap}
            accessibilityRole="button"
            accessibilityLabel={t(S.confirm.changePickup)}
            style={({ pressed }) => [styles.stopRow, pressed && styles.pressed]}
          >
            <View style={styles.stopStart} />
            <Text style={styles.stopText} numberOfLines={1}>
              {fromName || quote?.fromZoneCode || t(S.confirm.findingYou)}
            </Text>
            {canPickOnMap ? <Text style={styles.stopChange}>{t(S.home.change)}</Text> : null}
          </Pressable>
          {/* Stops on the way, in order, each removable. */}
          {pickedStops.map((s, i) => (
            <View key={`${s.lat},${s.lng},${i}`}>
              <View style={styles.stopJoin} />
              <View style={styles.stopRow}>
                <View style={styles.stopVia} />
                <Text style={styles.stopText} numberOfLines={1}>
                  {s.label}
                </Text>
                <Pressable
                  onPress={() => removePickedStop(i)}
                  accessibilityRole="button"
                  accessibilityLabel={t(S.confirm.removeStop)}
                  hitSlop={12}
                  style={({ pressed }) => [pressed && styles.pressed]}
                >
                  <Text style={styles.stopRemove}>✕</Text>
                </Pressable>
              </View>
            </View>
          ))}
          <View style={styles.stopJoin} />
          <View style={styles.stopRow}>
            <View style={styles.stopEnd} />
            <Text style={styles.stopText} numberOfLines={1}>
              {toName || quote?.toZoneCode || ""}
            </Text>
          </View>
          {canPickOnMap && pickedStops.length < MAX_STOPS ? (
            <Pressable
              onPress={addStop}
              accessibilityRole="button"
              style={({ pressed }) => [styles.addStop, pressed && styles.pressed]}
            >
              <Text style={styles.stopChange}>+ {t(S.confirm.addStop)}</Text>
            </Pressable>
          ) : null}
          {preview ? (
            <Text style={styles.tripLength}>
              {t(S.confirm.aboutTrip, { n: preview.minutes, km: preview.km.toFixed(1) })}
            </Text>
          ) : null}
        </View>

        {/*
          Where at the pickup. A landmark is a hundred people at a motor park;
          "blue gate behind the church" is one. Optional, and short.
        */}
        <Text style={styles.sectionLabel}>{t(S.confirm.noteLabel)}</Text>
        <TextInput
          style={styles.noteInput}
          value={note}
          onChangeText={setNote}
          placeholder={t(S.confirm.notePlaceholder)}
          placeholderTextColor={c.muted}
          accessibilityLabel={t(S.confirm.noteLabel)}
          maxLength={PICKUP_NOTE_MAX}
          returnKeyType="done"
        />

        {/*
          For somebody else: her mother at Great Soppo, a guest at the motor
          park. Off by default; two fields when on.
        */}
        <Pressable
          onPress={() => setForOther((v) => !v)}
          accessibilityRole="switch"
          accessibilityState={{ checked: forOther }}
          style={({ pressed }) => [styles.otherToggle, pressed && styles.pressedSoft]}
        >
          <View style={[styles.check, forOther && styles.checkOn]}>
            {forOther ? <CheckIcon size={14} color={c.onAction} weight="bold" /> : null}
          </View>
          <View style={styles.otherWords}>
            <Text style={styles.otherTitle}>{t(S.confirm.forSomeoneElse)}</Text>
            <Text style={styles.otherWhy}>{t(S.confirm.forSomeoneElseWhy)}</Text>
          </View>
        </Pressable>
        {forOther ? (
          <View style={styles.otherFields}>
            <TextInput
              style={styles.noteInput}
              value={otherName}
              onChangeText={setOtherName}
              placeholder={t(S.confirm.passengerName)}
              placeholderTextColor={c.muted}
              accessibilityLabel={t(S.confirm.passengerName)}
              maxLength={60}
              autoCapitalize="words"
            />
            <TextInput
              style={styles.noteInput}
              value={otherPhone}
              onChangeText={setOtherPhone}
              placeholder={t(S.confirm.passengerPhone)}
              placeholderTextColor={c.muted}
              accessibilityLabel={t(S.confirm.passengerPhone)}
              keyboardType="phone-pad"
              maxLength={20}
            />
          </View>
        ) : null}

        {/* The one dark surface in the app. */}
        <View style={styles.fareCard}>
          {price === null ? (
            <ActivityIndicator color={c.onAction} />
          ) : (
            <>
              <View style={styles.fareHead}>
                <Text style={styles.fareLabel}>{t(S.confirm.yourFare)}</Text>
                {quote?.hillFare ? (
                  <View style={styles.hillRow}>
                    <MountainsIcon size={14} color={c.onActionSoft} />
                    <Text style={styles.fareLabel}>{t(S.confirm.upTheHill)}</Text>
                  </View>
                ) : null}
              </View>
              <View style={styles.fareRow}>
                <Text style={styles.fare}>{xaf(price)}</Text>
                <Text style={styles.fareUnit}>FCFA</Text>
              </View>
              <View style={styles.promise}>
                <CheckIcon size={16} color={c.onActionSoft} weight="bold" />
                <Text style={styles.promiseText}>{t(S.confirm.fixedPrice)}</Text>
              </View>
              {discount && payment !== "CASH" ? (
                <View style={styles.promise}>
                  <GiftIcon size={16} color={c.onActionSoft} weight="bold" />
                  <Text style={styles.promiseText}>
                    {t(discount.reason === "FIRST_RIDE" ? S.confirm.firstRideOff : S.confirm.creditOff, {
                      n: xaf(discount.xaf),
                    })}
                  </Text>
                </View>
              ) : null}
            </>
          )}
        </View>

        {motoOffered || vehicle === "MOTO" ? (
          <>
            <Text style={styles.sectionLabel}>{t(S.confirm.rideIn)}</Text>
            <View style={styles.payRow}>
              {(["CAR", "MOTO"] as const).map((v) => {
                const chosen = vehicle === v;
                return (
                  <Pressable
                    key={v}
                    onPress={() => setVehicle(v)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: chosen }}
                    accessibilityLabel={t(v === "CAR" ? S.confirm.taxi : S.confirm.moto)}
                    style={({ pressed }) => [styles.payTile, chosen && styles.payTileOn, pressed && styles.pressed]}
                  >
                    {v === "CAR" ? (
                      <CarIcon size={22} color={chosen ? c.action : c.muted} />
                    ) : (
                      <MotorcycleIcon size={22} color={chosen ? c.action : c.muted} />
                    )}
                    <Text style={[styles.payLabel, chosen && styles.payLabelOn]}>
                      {t(v === "CAR" ? S.confirm.taxi : S.confirm.moto)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {vehicle === "MOTO" ? <Text style={styles.note}>{t(S.confirm.motoHelmet)}</Text> : null}
          </>
        ) : null}

        <Text style={styles.sectionLabel}>{t(S.confirm.payWith)}</Text>
        <View style={styles.payRow}>
          {PAYMENTS.map((p) => {
            const chosen = payment === p.key;
            return (
              <Pressable
                key={p.key}
                onPress={() => setPayment(p.key)}
                accessibilityRole="radio"
                accessibilityState={{ selected: chosen }}
                accessibilityLabel={t(p.label)}
                style={({ pressed }) => [styles.payTile, chosen && styles.payTileOn, pressed && styles.pressed]}
              >
                {p.key === "CASH" ? (
                  <WalletIcon size={22} color={chosen ? c.action : c.muted} />
                ) : (
                  <DeviceMobileIcon size={22} color={chosen ? c.action : c.muted} />
                )}
                <Text style={[styles.payLabel, chosen && styles.payLabelOn]}>{t(p.label)}</Text>
                {p.key !== "CASH" && phoneSaving > 0 ? (
                  <Text style={styles.paySave}>−{phoneSaving}</Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
        {discount && payment === "CASH" ? (
          <Text style={styles.note}>{t(S.confirm.discountIfPhone, { n: xaf(discount.xaf) })}</Text>
        ) : saving > 0 ? (
          <Text style={styles.note}>{t(S.confirm.phoneSaves, { n: saving })}</Text>
        ) : null}

        <Pressable
          onPress={() => setWomanDriverOnly((v) => !v)}
          accessibilityRole="switch"
          accessibilityState={{ checked: womanDriverOnly }}
          accessibilityLabel={t(S.confirm.womanDriverOnly)}
          style={({ pressed }) => [styles.toggleRow, womanDriverOnly && styles.toggleRowOn, pressed && styles.pressed]}
        >
          <UserCircleIcon size={22} color={womanDriverOnly ? c.action : c.muted} />
          <Text style={[styles.toggleLabel, womanDriverOnly && styles.toggleLabelOn]}>
            {t(S.confirm.womanDriver)}
          </Text>
          {womanDriverOnly ? (
            <CheckIcon size={20} color={c.action} weight="bold" />
          ) : (
            <CircleIcon size={20} color={c.controlEdge} />
          )}
        </Pressable>

        {error ? <Text style={styles.error}>{t(error)}</Text> : null}

        <Pressable
          onPress={book}
          disabled={busy || price === null || !otherReady}
          accessibilityRole="button"
          accessibilityLabel={t(vehicle === "MOTO" ? S.confirm.findMoto : S.confirm.findTaxi)}
          style={({ pressed }) => [
            styles.cta,
            pressed && styles.ctaPressed,
            (busy || price === null || !otherReady) && styles.ctaOff,
          ]}
        >
          {busy ? <ActivityIndicator color={c.onAction} /> : <Text style={styles.ctaLabel}>{t(vehicle === "MOTO" ? S.confirm.findMoto : S.confirm.findTaxi)}</Text>}
        </Pressable>
      </Sheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: c.paper },
  pressed: { opacity: 0.7 },
  back: { position: "absolute", left: space.lg },

  route: {
    gap: space.sm,
    padding: space.lg,
    borderRadius: radius.lg,
    backgroundColor: c.card,
    borderWidth: 1,
    borderColor: c.edge,
  },
  stopRow: { flexDirection: "row", alignItems: "center", gap: space.md },
  /* Start is a ring, end is a square. Shape, not only colour, tells them apart. */
  stopStart: { width: 10, height: 10, borderRadius: 5, borderWidth: 3, borderColor: c.action },
  stopEnd: { width: 10, height: 10, borderRadius: 2, backgroundColor: c.amber },
  /* A stop on the way: a small filled dot, between the start ring and the end square. */
  stopVia: { width: 8, height: 8, borderRadius: 4, marginHorizontal: 1, backgroundColor: c.inkSoft },
  stopRemove: { ...type.bodyStrong, color: c.muted, paddingHorizontal: space.xs },
  addStop: { marginTop: space.sm, alignSelf: "flex-start", minHeight: 32, justifyContent: "center" },
  stopJoin: { marginLeft: 4, width: 2, height: 14, backgroundColor: c.lineStrong },
  stopText: { ...type.bodyStrong, color: c.ink, flexShrink: 1, flexGrow: 1 },
  stopChange: { ...type.secondaryStrong, color: c.actionText },
  tripLength: { ...type.secondary, color: c.muted, marginTop: space.xs, marginLeft: space.lg + 2 },

  noteInput: {
    ...type.body,
    color: c.ink,
    minHeight: 48,
    paddingHorizontal: space.lg,
    borderRadius: radius.md,
    backgroundColor: c.card,
    borderWidth: 1.5,
    borderColor: c.controlEdge,
  },

  fareCard: {
    marginTop: space.md,
    padding: space.lg,
    borderRadius: radius.lg,
    backgroundColor: c.action,
    gap: space.md,
  },
  fareHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  fareLabel: { ...type.secondaryStrong, color: c.onActionSoft },
  hillRow: { flexDirection: "row", alignItems: "center", gap: space.xs },
  fareRow: { flexDirection: "row", alignItems: "baseline", gap: space.sm },
  fare: { ...type.fare, color: c.onAction, fontVariant: ["tabular-nums"] },
  fareUnit: { ...type.heading, color: c.onAction },
  promise: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingTop: space.md,
    borderTopWidth: 1,
    borderTopColor: c.onActionLine,
  },
  promiseText: { ...type.secondaryStrong, color: c.onActionSoft, flexShrink: 1 },

  sectionLabel: { ...type.label, color: c.inkSoft, marginTop: space.lg, marginBottom: space.sm },
  otherToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: touch.min,
    marginTop: space.md,
    paddingVertical: space.sm,
  },
  pressedSoft: { opacity: 0.7 },
  check: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: c.controlEdge,
    alignItems: "center",
    justifyContent: "center",
  },
  checkOn: { backgroundColor: c.action, borderColor: c.action },
  otherWords: { flexShrink: 1, gap: 2 },
  otherTitle: { ...type.bodyStrong, color: c.ink },
  otherWhy: { ...type.secondary, color: c.muted },
  otherFields: { gap: space.sm, marginTop: space.xs },
  payRow: { flexDirection: "row", gap: space.sm },
  payTile: {
    flexGrow: 1,
    flexBasis: 0,
    minHeight: 76,
    borderRadius: radius.md,
    backgroundColor: c.card,
    borderWidth: 1.5,
    borderColor: c.controlEdge,
    alignItems: "center",
    justifyContent: "center",
    gap: space.xs,
    paddingHorizontal: space.xs,
  },
  payTileOn: { borderWidth: 2, borderColor: c.actionBright },
  payLabel: { ...type.secondaryStrong, color: c.inkSoft },
  payLabelOn: { color: c.ink },
  paySave: { ...type.secondary, color: c.actionText, fontVariant: ["tabular-nums"] },

  note: { ...type.secondary, color: c.muted, marginTop: space.sm },

  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    marginTop: space.lg,
    minHeight: touch.secondaryButtonMinHeight,
    paddingHorizontal: space.lg,
    borderRadius: radius.md,
    backgroundColor: c.card,
    borderWidth: 1.5,
    borderColor: c.controlEdge,
  },
  toggleRowOn: { borderWidth: 2, borderColor: c.actionBright },
  toggleLabel: { ...type.bodyStrong, color: c.inkSoft, flexGrow: 1 },
  toggleLabelOn: { color: c.ink },

  error: { ...type.secondary, color: c.danger, marginTop: space.md },

  cta: {
    marginTop: space.xl,
    minHeight: 56,
    borderRadius: radius.md,
    backgroundColor: c.action,
    alignItems: "center",
    justifyContent: "center",
  },
  ctaPressed: { backgroundColor: c.actionPressed },
  ctaOff: { opacity: 0.45 },
  ctaLabel: { ...type.button, color: c.onAction },
});
