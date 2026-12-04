/**
 * A trip, from accepted to paid.
 *
 * One screen for four states, because a driver mid-shift should never wonder
 * which screen he is on — the page is always "the ride I am doing" and only its
 * one button changes:
 *
 *   ACCEPTED     I AM HERE       he has reached her
 *   ARRIVED      the PIN gate    she reads four digits, he types them
 *   IN_PROGRESS  FINISH RIDE     he has dropped her
 *   COMPLETED    the fare, and whether it has actually been paid
 *
 * The PIN is the whole safety design and it only works in this direction: the
 * rider holds it, the driver asks for it. He never sees it, which is why
 * TripDetail types `pin` as `undefined` — the API does not send it to him and
 * the compiler will not let a screen render it by accident.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Alert } from "@/ui/alert";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as Location from "expo-location";
import { ApiError } from "@/api/client";
import { trips, type PaymentMethod, type TripDetail } from "@/api/driver";
import { useDriverRealtime } from "@/realtime/DriverRealtime";
import { pushPosition } from "@/realtime/socket";
import { cardShadow, palette, primaryButton, radius, space, touch, type, xaf } from "@/theme";
import { S } from "@/content/strings";
import { Face, useTripFace } from "@/ui/trip-face";
import { useT, type Phrase } from "@/ui/i18n";
import { keyboardBehavior, useScrollPastKeyboard } from "@/ui/keyboard";
import { MapPanel } from "@/ui/map";
import { NavigationArrowIcon } from "@/ui/icons";
import { haversineM } from "@/ui/map-frame";
import { useLivePosition } from "@/ui/position";
import { useTripRoute } from "@/ui/use-trip-route";

const c = palette("light");

/** How often his position goes up while he is carrying someone. */
const POSITION_INTERVAL_MS = 10_000;

/** The least time between two positions sent because he moved. */
const PUSH_AT_MOST_EVERY_MS = 3000;

/** His map: enough to see the junction ahead, not so much that the buttons scroll away. */
const MAP_HEIGHT = 220;
/** Her live dot is trusted for this long after her phone last said. */
const HER_POSITION_FRESH_MS = 2 * 60_000;
/** Further than this from her pickup pin, and he is told she has moved. */
const HER_MOVED_M = 40;

const PAYMENT_LABEL: Record<PaymentMethod, Phrase> = {
  CASH: S.job.paysCash,
  MOMO: S.job.paidMomo,
  ORANGE_MONEY: S.job.paidOrange,
};

function errorFor(err: unknown): Phrase {
  if (!(err instanceof ApiError)) return S.driver.didNotWorkTryAgain;
  switch (err.code) {
    case "offline":
      return S.driver.offlineMoment;
    case "wrong_pin":
      return S.job.wrongPin;
    // The API's word for "somebody already moved this trip on". This read
    // "bad_state" for a long time, so the message never once appeared.
    case "wrong_state":
      return S.job.movedOn;
    case "already_paid":
      return S.job.alreadyPaid;
    default:
      return S.driver.didNotWorkTryAgain;
  }
}

/** What he is told once the ride is over, by where the money stands. */
function doneLine(trip: TripDetail): Phrase {
  switch (trip.fare.state) {
    case "CASH":
      return S.job.takeCash;
    case "WAITING":
      return S.job.payWaiting;
    case "FAILED":
      return S.job.payFailed;
    case "PAID_IN_CASH":
      return S.job.paidInCash;
    default:
      return S.job.paidByPhone;
  }
}

/** The one line at the top that says where in the ride he is. */
function stageLine(status: TripDetail["status"]): Phrase {
  switch (status) {
    case "ACCEPTED":
      return S.job.goGetHer;
    case "ARRIVED":
      return S.job.youAreThere;
    case "IN_PROGRESS":
      return S.job.carryingHer;
    case "COMPLETED":
      return S.job.finished;
    default:
      return S.job.over;
  }
}

export default function Trip() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const t = useT();
  const { cancelledTripId, acknowledgeCancellation, completedTripId, fareNews, riderAt } = useDriverRealtime();
  // The PIN gate puts a keypad over the bottom half of this screen.
  const scroll = useScrollPastKeyboard();

  const [trip, setTrip] = useState<TripDetail | null>(null);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Phrase | null>(null);
  // Her face, while he is on his way and while he waits — the moment he is
  // looking for one person in a crowd at a junction.
  const riderFace = useTripFace(
    trip?.id,
    Boolean(trip?.rider?.hasPhoto) && (trip?.status === "ACCEPTED" || trip?.status === "ARRIVED"),
  );

  const load = useCallback(async () => {
    if (!id) return;
    try {
      setTrip(await trips.get(id));
      setError(null);
    } catch (err) {
      setError(errorFor(err));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Her phone paid, or did not: read the trip again.
  useEffect(() => {
    if (id && fareNews?.tripId === id) void load();
  }, [fareNews, id, load]);

  /**
   * While her prompt is out, look every few seconds.
   *
   * He is standing at the kerb deciding whether to let her walk away. The
   * socket usually says first; this is for when it does not.
   */
  const fareWaiting = trip?.status === "COMPLETED" && trip.fare.state === "WAITING";
  useEffect(() => {
    if (!fareWaiting) return;
    const every = setInterval(() => void load(), 5_000);
    return () => clearInterval(every);
  }, [fareWaiting, load]);

  /**
   * She cancelled.
   *
   * Told plainly and then out — leaving him on a dead trip screen is how a
   * driver ends up waiting at a junction for somebody who is not coming.
   */
  useEffect(() => {
    if (!id || cancelledTripId !== id) return;
    acknowledgeCancellation();
    Alert.alert(t(S.job.sheCancelled), t(S.job.sheCancelledWhy), [
      { text: t(S.job.ok), onPress: () => router.replace("/(driver)") },
    ]);
  }, [cancelledTripId, id, acknowledgeCancellation, router]);

  /**
   * Somebody else finished this ride — ops from the console, after he rang to
   * say his screen had frozen, or the server because it ran for hours. Show it
   * as finished, with the money line, rather than a FINISH button that will be
   * refused.
   */
  useEffect(() => {
    if (id && completedTripId === id) void load();
  }, [completedTripId, id, load]);

  /**
   * His position, while it matters.
   *
   * Only between accepting and finishing: this is what draws the taxi moving on
   * her phone and on the share link her mother is watching. It stops the moment
   * the ride ends, because after that it is only costing him data.
   */
  const status = trip?.status;
  const live = status === "ACCEPTED" || status === "ARRIVED" || status === "IN_PROGRESS";
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!live) return;
    let stopped = false;

    const send = async () => {
      try {
        const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        if (!stopped) pushPosition(pos.coords.latitude, pos.coords.longitude);
      } catch {
        // No fix right now. Normal under the trees on the Molyko road, and not
        // worth telling him about — the next tick will get one.
      }
    };

    void send();
    timer.current = setInterval(send, POSITION_INTERVAL_MS);
    return () => {
      stopped = true;
      if (timer.current) clearInterval(timer.current);
      timer.current = null;
    };
  }, [live]);

  /**
   * And the moment he moves.
   *
   * The ten-second tick alone made the taxi jump on her map, and a stationary
   * one look frozen. His phone is followed while the ride is live: that draws
   * his own dot on the map below, and each new position goes up straight away —
   * no more than one every few seconds. The tick above stays as the heartbeat
   * for a driver standing still at the pickup.
   */
  const mine = useLivePosition(live);
  const lastPush = useRef(0);
  useEffect(() => {
    if (!live || !mine) return;
    const now = Date.now();
    if (now - lastPush.current < PUSH_AT_MOST_EVERY_MS) return;
    lastPush.current = now;
    pushPosition(mine.lat, mine.lng);
  }, [live, mine]);

  /**
   * Where she is now, while he is coming for her.
   *
   * The socket brings it as her phone moves; the trip read covers a screen
   * opened in between. Whichever is newer wins, and anything older than two
   * minutes is dropped — a dot that stopped updating is a guess, and the
   * pickup pin is the better one.
   */
  const comingForHer = status === "ACCEPTED" || status === "ARRIVED";
  const fromSocket = riderAt && riderAt.tripId === id ? riderAt : null;
  const fromRead = trip?.rider?.riderPosition ?? null;
  const herLatest =
    fromSocket && fromRead ? (fromSocket.at >= fromRead.at ? fromSocket : fromRead) : (fromSocket ?? fromRead);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!comingForHer) return;
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(tick);
  }, [comingForHer]);
  const herNow =
    comingForHer && herLatest && now - Date.parse(herLatest.at) < HER_POSITION_FRESH_MS
      ? { lat: herLatest.lat, lng: herLatest.lng }
      : null;
  const herMoved = herNow && trip ? haversineM(herNow, trip.pickup) > HER_MOVED_M : false;

  /**
   * Turn-by-turn, in the app he already knows.
   *
   * Our map draws the road but does not speak, and most of Buea's streets have
   * no name to speak of. Google Maps on his phone does the talking: to where
   * she is now if her phone is telling us, else her pickup pin; once she is
   * in, to where she is going.
   */
  function navigate() {
    if (!trip) return;
    const to = status === "IN_PROGRESS" ? (trip.drop.lat != null && trip.drop.lng != null ? trip.drop : null) : (herNow ?? trip.pickup);
    if (!to || to.lat == null || to.lng == null) return;
    void Linking.openURL(
      `https://www.google.com/maps/dir/?api=1&destination=${to.lat},${to.lng}&travelmode=driving`,
    );
  }

  /** His road: to her pickup, then to where she is going. Drawn, and in minutes. */
  const route = useTripRoute(
    live && id ? () => trips.route(id) : null,
    status ?? "",
    mine ? `${mine.lat},${mine.lng}` : "",
  );

  async function step(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(errorFor(err));
      // A second tap that lost the race: show where the trip actually is now.
      if (err instanceof ApiError && err.code === "wrong_state") await load();
    } finally {
      setBusy(false);
    }
  }

  async function startRide() {
    if (!id) return;
    setBusy(true);
    setError(null);
    try {
      await trips.start(id, pin);
      setPin("");
      await load();
    } catch (err) {
      setError(errorFor(err));
      // A wrong PIN clears the field. Re-reading four digits is quicker than
      // hunting for the one he mistyped.
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  /** She paid him at the kerb instead. Recorded, so it counts in his earnings. */
  async function tookCash() {
    if (!id) return;
    setBusy(true);
    setError(null);
    try {
      const { fare } = await trips.paidCash(id);
      setTrip((current) => (current ? { ...current, fare } : current));
    } catch (err) {
      setError(errorFor(err));
      if (err instanceof ApiError && err.code === "already_paid") await load();
    } finally {
      setBusy(false);
    }
  }

  function callHer() {
    // Booked for somebody else: he calls the person he is collecting.
    const phone = trip?.passenger?.phone ?? trip?.rider?.phone;
    if (!phone) {
      setError(S.job.noNumber);
      return;
    }
    void Linking.openURL(`tel:${phone}`);
  }

  function confirmCancel() {
    if (!id) return;
    Alert.alert(t(S.job.dropAsk), t(S.job.dropWhy), [
      { text: t(S.job.keepIt), style: "cancel" },
      {
        text: t(S.job.dropIt),
        style: "destructive",
        onPress: () =>
          void step(async () => {
            await trips.cancel(id, "driver_cannot_reach");
            router.replace("/(driver)");
          }),
      },
    ]);
  }

  function getHelp() {
    if (!id) return;
    void trips
      .sos(id, { note: "driver pressed get help" })
      .then((raised) =>
        Alert.alert(
          t(S.trip.helpComing),
          raised.contactsTold > 0 ? `${t(S.trip.helpCominWhy)}\n\n${t(S.contacts.texted)}` : t(S.trip.helpCominWhy),
        ),
      )
      .catch(() => Alert.alert(t(S.trip.helpFailed), t(S.trip.callPolice)));
  }

  if (!trip) {
    return (
      <View style={styles.centre}>
        {error ? <Text style={styles.error}>{t(error)}</Text> : <ActivityIndicator color={c.action} />}
      </View>
    );
  }

  const done = trip.status === "COMPLETED";

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={keyboardBehavior}>
      <ScrollView
        ref={scroll}
        style={styles.flex}
        contentContainerStyle={[
          styles.page,
          { paddingTop: insets.top + space.md, paddingBottom: insets.bottom + space.xxl },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.stage}>{t(stageLine(trip.status))}</Text>
        {route && trip.status === "ACCEPTED" && route.leg === "to_pickup" ? (
          <Text style={styles.minutes}>{t(S.job.minToHer, { n: route.minutes })}</Text>
        ) : null}
        {route && trip.status === "IN_PROGRESS" && route.leg === "to_drop" ? (
          <Text style={styles.minutes}>{t(S.job.minToDrop, { n: route.minutes })}</Text>
        ) : null}

        {/*
          Where he is and where he is heading: her pickup until she is in the
          car, then where she is going. Gone once the ride is over.
        */}
        {live ? (
          <View style={styles.mapCard}>
            <MapPanel
              height={MAP_HEIGHT}
              here={mine}
              destination={trip.status === "IN_PROGRESS" ? trip.drop : trip.pickup}
              rider={herNow}
              route={route?.line}
            />
          </View>
        ) : null}
        {live && herNow ? (
          <Text style={styles.herLive}>{t(herMoved ? S.job.herMoved : S.job.herLive)}</Text>
        ) : null}
        {live ? (
          <Pressable onPress={navigate} accessibilityRole="button" style={styles.navigate}>
            <NavigationArrowIcon size={20} color={c.action} weight="fill" />
            <Text style={styles.navigateLabel}>{t(S.job.navigate)}</Text>
          </Pressable>
        ) : null}

        <View style={styles.fareCard}>
          <View style={styles.fareRow}>
            <Text style={styles.fare}>{xaf(trip.priceXaf + (trip.discountXaf ?? 0))}</Text>
            <Text style={styles.fareUnit}>FCFA</Text>
          </View>
          <Text style={styles.payment}>{t(PAYMENT_LABEL[trip.paymentMethod])}</Text>
          {trip.discountXaf ? (
            <Text style={styles.payment}>{t(S.job.fromFako, { n: xaf(trip.discountXaf) })}</Text>
          ) : null}
        </View>

        {trip.rider && (trip.status === "ACCEPTED" || trip.status === "ARRIVED") ? (
          <View style={styles.rider}>
            <Face uri={riderFace} name={trip.rider.firstName} size={52} />
            <View style={styles.riderWords}>
              <Text style={styles.riderName}>
                {trip.passenger
                  ? t(S.job.pickingUp, { name: trip.passenger.name })
                  : trip.rider.firstName
                    ? t(S.job.pickingUp, { name: trip.rider.firstName })
                    : t(S.job.pickingUpRider)}
              </Text>
              {trip.passenger ? (
                <Text style={styles.riderHint}>
                  {trip.rider.firstName
                    ? t(S.job.bookedBy, { name: trip.rider.firstName })
                    : t(S.job.bookedForThem)}
                </Text>
              ) : null}
              {riderFace ? <Text style={styles.riderHint}>{t(S.job.lookFor)}</Text> : null}
            </View>
          </View>
        ) : null}

        <View style={styles.legs}>
          <Leg label={t(S.job.pickUp)} place={trip.pickupLabel} zone={trip.from.name} />
          {/* Until she is in the car, where at the pickup she said she is. */}
          {trip.pickupNote && trip.status !== "IN_PROGRESS" && trip.status !== "COMPLETED" ? (
            <Text style={styles.herNote}>{t(S.job.herNote, { note: trip.pickupNote })}</Text>
          ) : null}
          {/* Her stops on the way, in the order she will ask for them. */}
          {(trip.stops ?? []).map((s, i) => (
            <Leg key={`${s.lat},${s.lng},${i}`} label={t(S.job.stopN, { n: i + 1 })} place={s.label} zone={s.label} />
          ))}
          <Leg label={t(S.job.drop)} place={trip.dropLabel} zone={trip.to.name} />
        </View>

        {trip.needsHelmet && !done ? <Text style={styles.helmet}>{t(S.job.spareHelmet)}</Text> : null}
        {error ? <Text style={styles.error}>{t(error)}</Text> : null}

        {trip.status === "ACCEPTED" ? (
          <Primary label={t(S.job.iAmHere)} busy={busy} onPress={() => void step(() => trips.arrived(trip.id))} />
        ) : null}

        {trip.status === "ARRIVED" ? (
          <View style={styles.pinBlock}>
            <Text style={styles.pinTitle}>{t(S.job.askHerNumber)}</Text>
            <Text style={styles.pinHelp}>{t(S.job.askHerNumberWhy)}</Text>
            <TextInput
              style={styles.pinInput}
              value={pin}
              onChangeText={(v) => setPin(v.replace(/\D/g, "").slice(0, 4))}
              placeholder="0000"
              placeholderTextColor={c.muted}
              keyboardType="number-pad"
              editable={!busy}
              accessibilityLabel={t(S.job.herFourDigits)}
              maxLength={4}
            />
            <Primary label={t(S.job.startRide)} busy={busy} disabled={pin.length !== 4} onPress={() => void startRide()} />
          </View>
        ) : null}

        {trip.status === "IN_PROGRESS" ? (
          <Primary label={t(S.job.finishRide)} busy={busy} onPress={() => void step(() => trips.complete(trip.id))} />
        ) : null}

        {done ? (
          <View style={styles.doneBlock}>
            <Text style={styles.doneText}>{t(doneLine(trip))}</Text>
            {trip.fare.state === "WAITING" ? <Text style={styles.doneWhy}>{t(S.job.payWaitingWhy)}</Text> : null}
            {trip.fare.state === "FAILED" ? (
              <>
                <Text style={styles.doneWhy}>{t(S.job.payFailedWhy, { amount: xaf(trip.priceXaf) })}</Text>
                <Primary label={t(S.job.tookCash)} busy={busy} onPress={() => void tookCash()} />
                {/* She walked off without paying: he is not kept on this screen. */}
                <Pressable onPress={() => router.replace("/(driver)")} accessibilityRole="button" style={styles.minor}>
                  <Text style={styles.minorLabel}>{t(S.job.notPaidLeave)}</Text>
                </Pressable>
              </>
            ) : (
              <Primary label={t(S.job.done)} busy={false} onPress={() => router.replace("/(driver)")} />
            )}
          </View>
        ) : null}

        {!done ? (
          <>
            {/*
              There was a "Call her" here. It opened the dialler with no number
              in it, because a driver is never sent a rider's number — the API
              withholds it on purpose and a test holds it to that. She has his,
              and can ring him; a button that cannot work is worse than none.
            */}
            {/*
              And no "Drop this ride" once she is in the car. The server has
              always refused it from that point; the button stayed, and pressing
              it produced an error halfway up the hill.
            */}
            <View style={styles.minorActions}>
              {/* This dialled an empty number: the API never sent hers. */}
              <Pressable onPress={callHer} accessibilityRole="button" style={styles.minor}>
                <Text style={styles.minorLabel}>{t(S.job.callHer)}</Text>
              </Pressable>
              {status === "IN_PROGRESS" ? null : (
              <Pressable onPress={confirmCancel} accessibilityRole="button" style={styles.minor}>
                <Text style={[styles.minorLabel, styles.minorDanger]}>{t(S.job.dropRide)}</Text>
              </Pressable>
              )}
            </View>

            <Pressable
              onPress={getHelp}
              accessibilityRole="button"
              accessibilityLabel={t(S.job.getHelpLabel)}
              style={styles.sos}
            >
              <Text style={styles.sosLabel}>{t(S.job.getHelp)}</Text>
            </Pressable>
          </>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/**
 * One end of the trip.
 *
 * The zone line is dropped when it only repeats the place. A landmark often
 * carries its zone's name — Checkpoint sits in Checkpoint, the University of
 * Buea is its own zone — and "Checkpoint / Checkpoint" reads as a bug to the
 * person holding the phone, not as extra detail.
 */
function Leg({ label, place, zone }: { label: string; place: string; zone: string }) {
  const zoneAddsSomething = zone.trim().toLowerCase() !== place.trim().toLowerCase();
  return (
    <View style={styles.leg}>
      <Text style={styles.legLabel}>{label}</Text>
      <Text style={styles.legPlace}>{place}</Text>
      {zoneAddsSomething ? <Text style={styles.legZone}>{zone}</Text> : null}
    </View>
  );
}

function Primary({
  label,
  busy,
  disabled,
  onPress,
}: {
  label: string;
  busy: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={busy || disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.primary,
        pressed && styles.primaryPressed,
        (busy || disabled) && styles.primaryDisabled,
      ]}
    >
      {busy ? <ActivityIndicator color={c.onAction} /> : <Text style={styles.primaryLabel}>{label}</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: c.paper },
  centre: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: c.paper, padding: space.lg },
  page: { paddingHorizontal: space.lg, gap: space.md },

  stage: { ...type.title, color: c.ink },
  minutes: { ...type.bodyStrong, color: c.inkSoft },

  mapCard: { borderRadius: radius.md, overflow: "hidden", borderWidth: 1, borderColor: c.line },

  fareCard: {
    backgroundColor: c.card,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: c.line,
    padding: space.lg,
    ...cardShadow,
  },
  fareRow: { flexDirection: "row", alignItems: "baseline", gap: space.xs },
  fare: { ...type.fare, color: c.ink },
  fareUnit: { ...type.heading, color: c.muted },
  payment: { ...type.body, color: c.inkSoft, marginTop: space.xs },

  legs: { gap: space.md },
  rider: { flexDirection: "row", alignItems: "center", gap: space.md },
  riderWords: { flexShrink: 1, gap: 2 },
  riderName: { ...type.bodyStrong, color: c.ink },
  riderHint: { ...type.secondary, color: c.muted },
  leg: { gap: 2 },
  legLabel: { ...type.label, color: c.muted },
  legPlace: { ...type.body, color: c.ink },
  herNote: {
    ...type.body,
    color: c.ink,
    fontStyle: "italic",
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: c.amberTint,
  },
  legZone: { ...type.secondary, color: c.muted },

  helmet: { ...type.secondary, color: c.hill },
  error: { ...type.secondary, color: c.danger },

  pinBlock: { gap: space.sm },
  pinTitle: { ...type.heading, color: c.ink },
  pinHelp: { ...type.bodyPlain, color: c.inkSoft },
  pinInput: {
    ...type.fareSmall,
    color: c.ink,
    backgroundColor: c.card,
    borderWidth: 1,
    borderColor: c.lineStrong,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    minHeight: touch.min,
    letterSpacing: 8,
    textAlign: "center",
  },

  primary: { ...primaryButton, backgroundColor: c.action },
  primaryPressed: { backgroundColor: c.actionPressed },
  primaryDisabled: { opacity: 0.45 },
  primaryLabel: { ...type.heading, color: c.onAction, letterSpacing: 0.5 },

  doneBlock: { gap: space.md },
  doneText: { ...type.bodyPlain, color: c.inkSoft },
  doneWhy: { ...type.secondary, color: c.muted },

  minorActions: { flexDirection: "row", gap: space.md, marginTop: space.sm },
  minor: { flex: 1, minHeight: touch.min, alignItems: "center", justifyContent: "center" },
  minorLabel: { ...type.body, color: c.action },
  minorDanger: { color: c.muted },

  herLive: { ...type.secondary, color: c.muted, marginTop: space.sm },
  navigate: {
    flexDirection: "row",
    gap: space.sm,
    minHeight: touch.secondaryButtonMinHeight,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: c.action,
    alignItems: "center",
    justifyContent: "center",
    marginTop: space.md,
  },
  navigateLabel: { ...type.bodyStrong, color: c.action },

  sos: {
    minHeight: touch.secondaryButtonMinHeight,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: c.danger,
    alignItems: "center",
    justifyContent: "center",
    marginTop: space.lg,
  },
  sosLabel: { ...type.heading, color: c.danger, letterSpacing: 0.5 },
});
