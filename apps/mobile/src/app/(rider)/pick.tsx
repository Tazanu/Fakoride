/**
 * Choose a place by moving the map under a pin.
 *
 * For everything the landmark list cannot hold: a compound in Bonduma, a
 * house behind a church, the far gate of a school. She drags the map until the
 * pin sits on the spot; we name it from the nearest landmark ("Near Malingo
 * Junction") and say whether Fako Ride goes there.
 *
 * Two jobs, one screen:
 *
 *   mode=drop    where she is going. "Go here" opens the confirm screen with
 *                this point as the drop-off, priced by its zone like any other.
 *   mode=pickup  where the taxi should come. "Pick me up here" sets it for the
 *                whole booking (see ui/picked) and goes back.
 */

import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { CaretLeftIcon, CrosshairIcon, MapPinIcon } from "@/ui/icons";
import { ApiError } from "@/api/client";
import { fares, geo, places, type PlaceKind, type Resolved } from "@/api/rider";
import { MapButton } from "@/ui/map";
import { BUEA, type LatLng } from "@/ui/map-frame";
import { MapPicker } from "@/ui/map-picker";
import { addPickedStop, setPickedPickup } from "@/ui/picked";
import { findMe } from "@/ui/position";
import { S } from "@/content/strings";
import { useT, type Phrase } from "@/ui/i18n";
import { mapPalette, palette, radius, space, type, xaf } from "@/theme";

const c = palette("light");

/** Within this of a landmark, the spot is the landmark; further, it is "near" it. */
const AT_LANDMARK_KM = 0.12;

/** Wait this long after the map stops before asking for a name. Data costs money. */
const RESOLVE_AFTER_MS = 350;

export default function PickOnMap() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const t = useT();
  const { mode, kind, startLat, startLng, fromLat, fromLng, fromName } = useLocalSearchParams<{
    mode: "drop" | "pickup" | "stop" | "save";
    /** With mode=save: which shortcut this sets. */
    kind?: PlaceKind;
    startLat?: string;
    startLng?: string;
    fromLat?: string;
    fromLng?: string;
    fromName?: string;
  }>();
  const forPickup = mode === "pickup";
  /** A stop on the way: added to the booking's list, then back to confirm. */
  const forStop = mode === "stop";
  /** Setting Home or Work: saved to the account, then back to the home screen. */
  const forSave = mode === "save" && (kind === "HOME" || kind === "WORK");
  const [saving, setSaving] = useState(false);

  const start: LatLng =
    startLat && startLng ? { lat: Number(startLat), lng: Number(startLng) } : BUEA;

  const [centre, setCentre] = useState<LatLng>(start);
  const [target, setTarget] = useState<LatLng | null>(null);
  const [place, setPlace] = useState<Resolved | null>(null);
  const [resolving, setResolving] = useState(true);
  const [problem, setProblem] = useState<Phrase | null>(null);
  const [price, setPrice] = useState<number | null>(null);

  // Name the spot each time the map comes to rest.
  useEffect(() => {
    let alive = true;
    setResolving(true);
    const timer = setTimeout(() => {
      void geo
        .resolve(centre.lat, centre.lng)
        .then((r) => {
          if (!alive) return;
          setPlace(r);
          setProblem(r.inArea ? null : S.pick.outside);
        })
        .catch((err: unknown) => {
          if (!alive) return;
          setPlace(null);
          setProblem(err instanceof ApiError && err.offline ? S.pick.offline : S.pick.outside);
        })
        .finally(() => alive && setResolving(false));
    }, RESOLVE_AFTER_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [centre.lat, centre.lng]);

  // Going somewhere: say what it costs from her pickup, as the list does.
  const toZone = place?.inArea ? place.zone.code : null;
  useEffect(() => {
    setPrice(null);
    if (forPickup || forStop || forSave || !toZone || !fromLat || !fromLng) return;
    let alive = true;
    void fares
      .quote({ fromLat: Number(fromLat), fromLng: Number(fromLng), toZone })
      .then((q) => alive && setPrice(q.priceXaf))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [forPickup, toZone, fromLat, fromLng]);

  /** What the driver will read. At a landmark, its name; otherwise "Near" it. */
  const label = place
    ? place.nearestLandmark && place.nearestLandmark.distanceKm <= AT_LANDMARK_KM
      ? place.label
      : t(S.pick.near, { place: place.label })
    : null;

  const ready = !resolving && !!place?.inArea && !!label;

  async function choose() {
    if (!place || !label || !ready) return;
    if (forSave && kind) {
      setSaving(true);
      try {
        await places.set(kind, centre.lat, centre.lng);
        router.back();
      } catch (err) {
        setProblem(err instanceof ApiError && err.offline ? S.pick.offline : S.pick.couldNotSave);
      } finally {
        setSaving(false);
      }
      return;
    }
    if (forPickup) {
      setPickedPickup({ lat: centre.lat, lng: centre.lng, label, zone: place.zone });
      router.back();
      return;
    }
    if (forStop) {
      addPickedStop({ lat: centre.lat, lng: centre.lng, label, zone: place.zone });
      router.back();
      return;
    }
    router.replace({
      pathname: "/(rider)/confirm",
      params: {
        toZone: place.zone.code,
        toName: label,
        dropLat: String(centre.lat),
        dropLng: String(centre.lng),
        fromName: fromName ?? "",
        lat: fromLat ?? "",
        lng: fromLng ?? "",
      },
    });
  }

  async function goToMe() {
    const me = await findMe();
    if (me) setTarget({ ...me });
  }

  return (
    <View style={styles.flex}>
      <View style={styles.flex}>
        <MapPicker start={start} target={target} onCentre={setCentre} />

        {/*
          The pin never moves; the map does. Its point is the middle of the
          map, so the icon is lifted by its own height and the tip lands there.
        */}
        <View pointerEvents="none" style={styles.pinWrap} accessibilityLabel={t(S.pick.pinLabel)}>
          <View style={styles.pinLift}>
            <MapPinIcon size={48} color={forPickup ? c.action : mapPalette.pin} weight="fill" />
          </View>
          <View style={styles.pinShadow} />
        </View>

        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel={t(S.pick.back)}
          style={({ pressed }) => [styles.back, { top: insets.top + space.sm }, pressed && styles.pressed]}
        >
          <MapButton>
            <CaretLeftIcon size={22} color={c.ink} />
          </MapButton>
        </Pressable>

        <Pressable
          onPress={() => void goToMe()}
          accessibilityRole="button"
          accessibilityLabel={t(S.pick.myLocation)}
          style={({ pressed }) => [styles.me, pressed && styles.pressed]}
        >
          <MapButton>
            <CrosshairIcon size={22} color={c.action} />
          </MapButton>
        </Pressable>
      </View>

      <View style={[styles.sheet, { paddingBottom: insets.bottom + space.lg }]}>
        <Text style={styles.title}>{t(forSave ? (kind === "WORK" ? S.pick.titleWork : S.pick.titleHome) : forPickup ? S.pick.titlePickup : forStop ? S.pick.titleStop : S.pick.titleDrop)}</Text>
        <Text style={styles.hint}>{t(S.pick.hint)}</Text>

        <View style={styles.placeRow}>
          {resolving ? (
            <>
              <ActivityIndicator color={c.action} />
              <Text style={styles.finding}>{t(S.pick.finding)}</Text>
            </>
          ) : problem ? (
            <Text style={styles.problem}>{t(problem)}</Text>
          ) : (
            <>
              <View style={styles.grow}>
                <Text style={styles.place} numberOfLines={2}>
                  {label}
                </Text>
              </View>
              {price !== null ? <Text style={styles.price}>{xaf(price)} FCFA</Text> : null}
            </>
          )}
        </View>

        <Pressable
          onPress={() => void choose()}
          disabled={!ready || saving}
          accessibilityRole="button"
          accessibilityState={{ disabled: !ready }}
          style={({ pressed }) => [styles.cta, pressed && styles.ctaPressed, !ready && styles.ctaOff]}
        >
          <Text style={styles.ctaLabel}>{t(forSave ? (kind === "WORK" ? S.pick.saveWork : S.pick.saveHome) : forPickup ? S.pick.pickMeHere : forStop ? S.pick.stopHere : S.pick.goHere)}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const PIN = 48;

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: c.paper },
  grow: { flex: 1 },
  pressed: { opacity: 0.7 },

  pinWrap: {
    position: "absolute",
    left: "50%",
    top: "50%",
    width: PIN,
    height: PIN,
    marginLeft: -PIN / 2,
    marginTop: -PIN,
    alignItems: "center",
  },
  pinLift: { width: PIN, height: PIN },
  pinShadow: {
    width: 10,
    height: 4,
    borderRadius: 5,
    backgroundColor: "rgba(0,0,0,0.25)",
    marginTop: -2,
  },

  back: { position: "absolute", left: space.lg },
  me: { position: "absolute", right: space.lg, bottom: space.lg },

  sheet: {
    paddingHorizontal: space.lg,
    paddingTop: space.lg,
    gap: space.sm,
    backgroundColor: c.paper,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    marginTop: -radius.sheet,
  },
  title: { ...type.titleSmall, color: c.ink },
  hint: { ...type.secondary, color: c.muted },

  placeRow: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: c.card,
    borderWidth: 1,
    borderColor: c.edge,
  },
  finding: { ...type.secondary, color: c.muted },
  place: { ...type.bodyStrong, color: c.ink },
  price: { ...type.bodyStrong, color: c.ink, fontVariant: ["tabular-nums"] },
  problem: { ...type.secondary, color: c.danger, flex: 1 },

  cta: {
    marginTop: space.sm,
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
