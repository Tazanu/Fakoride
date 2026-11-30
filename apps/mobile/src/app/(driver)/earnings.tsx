/**
 * My money.
 *
 * Built from the Earnings artboard. The screen has one job beyond arithmetic:
 * make the flat fee legible as the bargain it is. "500 FCFA a day, nothing per
 * ride" sits directly under the week's takings so the two are read together.
 *
 * The ghost-town Monday is the detail that matters most. Mondays in Buea are
 * dead, and a driver who stayed home deserves a bar that says "you chose this"
 * rather than an empty gap that reads as a bad week. The API flags it; this
 * screen names it.
 */

import { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Alert } from "@/ui/alert";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { ApiError } from "@/api/client";
import { money, type Balance, type WeekEarnings } from "@/api/driver";
import { PaymentHistory } from "@/ui/payment-history";
import { S } from "@/content/strings";
import { plural, useT, type Phrase } from "@/ui/i18n";
import { cardShadow, palette, primaryButton, radius, space, touch, type, xaf } from "@/theme";

const c = palette("light");

/** Tall enough to read a difference, short enough to fit seven on a phone. */
/** Sunday first, to match `getUTCDay()`. */
const WEEKDAY: Phrase[] = [
  S.money.sun,
  S.money.mon,
  S.money.tue,
  S.money.wed,
  S.money.thu,
  S.money.fri,
  S.money.sat,
];

const BAR_MAX_HEIGHT = 96;

export default function Earnings() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const t = useT();

  const [week, setWeek] = useState<WeekEarnings | null>(null);
  const [balance, setBalance] = useState<Balance | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [cashingOut, setCashingOut] = useState(false);
  const [error, setError] = useState<Phrase | null>(null);

  const load = useCallback(async () => {
    try {
      const [w, b] = await Promise.all([money.week(), money.balance()]);
      setWeek(w);
      setBalance(b);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError && err.offline ? S.driver.offlinePullDown : null);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  async function cashOut() {
    if (!balance || balance.payableXaf <= 0) return;
    setCashingOut(true);
    try {
      const res = await money.cashOut();
      // "On its way", never "sent" — it lands seconds later, or it fails.
      // The API sends a sentence of its own; it is English, so we say it.
      Alert.alert(
        `${xaf(res.amountXaf)} FCFA`,
        t(res.status === "FAILED" ? S.money.didNotGoThrough : S.money.onItsWay),
      );
      await load();
    } catch (err) {
      const message =
        err instanceof ApiError
          ? err.code === "offline"
            ? S.driver.offlineMoment
            : err.code === "payout_refused"
              ? S.money.refused
              : S.money.didNotGoThrough
          : S.money.didNotGoThrough;
      Alert.alert(t(S.money.couldNotSend), t(message));
    } finally {
      setCashingOut(false);
    }
  }

  const peak = Math.max(1, ...(week?.days.map((d) => d.earnedXaf) ?? [1]));
  const canCashOut = (balance?.payableXaf ?? 0) > 0 && !cashingOut;

  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={[
        styles.page,
        { paddingTop: insets.top + space.md, paddingBottom: insets.bottom + space.xxl },
      ]}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            await load();
            setRefreshing(false);
          }}
          tintColor={c.action}
        />
      }
    >
      <View style={styles.header}>
        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel={t(S.money.back)}
          style={styles.back}
        >
          <Text style={styles.backLabel}>‹ {t(S.money.back)}</Text>
        </Pressable>
      </View>

      <Text style={styles.title}>{t(S.money.title)}</Text>
      {week ? (
        <Text style={styles.period}>{t(S.money.thisWeek, { from: week.from, to: week.to })}</Text>
      ) : null}

      {error ? <Text style={styles.error}>{t(error)}</Text> : null}

      {!week ? (
        <ActivityIndicator color={c.action} style={styles.loading} />
      ) : (
        <>
          <View style={styles.hero}>
            <Text style={styles.heroValue}>{xaf(week.earnedXaf)}</Text>
            <Text style={styles.heroUnit}>{t(S.money.earned)}</Text>
          </View>

          {/* One bar per day. A missing bar has to mean something. */}
          <View style={styles.chart}>
            {week.days.map((d) => {
              const height = Math.max(3, Math.round((d.earnedXaf / peak) * BAR_MAX_HEIGHT));
              // The API names the day in English. We have the date, so the
              // day is named here instead.
              const day = t(WEEKDAY[new Date(`${d.date}T00:00:00.000Z`).getUTCDay()] ?? S.money.mon);
              return (
                <View key={d.date} style={styles.barColumn}>
                  <View
                    accessible
                    accessibilityLabel={
                      d.ghostTown
                        ? t(S.money.barGhost, { day })
                        : t(S.money.barDay, {
                            day,
                            amount: xaf(d.earnedXaf),
                            rides: d.tripCount,
                          })
                    }
                    style={[
                      styles.bar,
                      { height },
                      d.worked ? styles.barWorked : styles.barIdle,
                      d.ghostTown && styles.barGhost,
                    ]}
                  />
                  <Text style={[styles.barDay, d.ghostTown && styles.barDayGhost]}>{day}</Text>
                </View>
              );
            })}
          </View>

          {week.days.some((d) => d.ghostTown) ? (
            <Text style={styles.ghostNote}>{t(S.money.ghostNote)}</Text>
          ) : null}

          <View style={styles.card}>
            <Text style={styles.cardTitle}>{t(S.money.feeTitle)}</Text>
            <Text style={styles.cardBody}>{t(S.money.feeBody)}</Text>
            <Text style={styles.cardFigure}>
              {t(plural(week.daysWorked, S.money.feeFigureOne, S.money.feeFigureMany), {
                paid: week.feesPaidCount,
                worked: week.daysWorked,
                fees: xaf(week.feesXaf),
                kept: xaf(week.keptXaf),
              })}
            </Text>
          </View>

          {/*
            The case for Fako Ride, in his own week's numbers. Shown straight:
            in a quiet week a percentage cut can cost less than a day fee, and
            then it says so instead of claiming a saving that is not there.
          */}
          {week.earnedXaf > 0 ? (
            <View style={[styles.card, week.commission.savedXaf > 0 && styles.vsCard]}>
              <Text style={styles.cardTitle}>{t(S.money.vsTitle, { rate: week.commission.ratePercent })}</Text>
              <Text style={styles.cardBody}>
                {t(S.money.vsTaken, { commission: xaf(week.commission.commissionXaf) })}
              </Text>
              <Text style={styles.cardFigure}>
                {week.commission.savedXaf > 0
                  ? t(S.money.vsSaved, { fees: xaf(week.commission.feesXaf), saved: xaf(week.commission.savedXaf) })
                  : t(S.money.vsSlow, { fees: xaf(week.commission.feesXaf) })}
              </Text>
            </View>
          ) : null}

          {/*
            This week's ride bonus: one sentence on what the next ride is
            worth, then a bar, then the tiers. Only when Fako is running one.
          */}
          {week.bonus && week.bonus.tiers.length > 0 ? (
            <View style={[styles.card, week.bonus.earnedXaf > 0 && styles.vsCard]}>
              <View style={styles.bonusHead}>
                <Text style={styles.cardTitle}>{t(S.money.bonusTitle)}</Text>
                <Text style={styles.cardBody}>{t(S.money.bonusRides, { n: week.bonus.rides })}</Text>
              </View>
              <Text style={styles.cardFigure}>
                {week.bonus.next
                  ? week.bonus.next.ridesToGo === 1
                    ? t(S.money.bonusOneMore, { amount: xaf(week.bonus.next.xaf) })
                    : t(S.money.bonusNext, { togo: week.bonus.next.ridesToGo, amount: xaf(week.bonus.next.xaf) })
                  : t(S.money.bonusAllDone)}
              </Text>
              {(() => {
                const top = week.bonus.tiers[week.bonus.tiers.length - 1]!.rides;
                const share = Math.min(1, week.bonus.rides / top);
                return (
                  <View
                    style={styles.bonusTrack}
                    accessibilityRole="progressbar"
                    accessibilityValue={{ min: 0, max: top, now: Math.min(week.bonus.rides, top) }}
                  >
                    <View style={[styles.bonusFill, { width: `${share * 100}%` }]} />
                    {week.bonus.tiers.map((tier) => (
                      <View
                        key={tier.rides}
                        style={[styles.bonusMark, { left: `${(tier.rides / top) * 100}%` }, tier.earned && styles.bonusMarkOn]}
                      />
                    ))}
                  </View>
                );
              })()}
              {week.bonus.tiers.map((tier) => (
                <Text key={tier.rides} style={[styles.cardBody, tier.earned && styles.bonusTierOn]}>
                  {tier.earned ? "✓ " : ""}
                  {t(S.money.bonusTier, { rides: tier.rides, amount: xaf(tier.xaf) })}
                </Text>
              ))}
              {week.bonus.earnedXaf > 0 ? (
                <Text style={styles.cardBody}>{t(S.money.bonusEarned, { amount: xaf(week.bonus.earnedXaf) })}</Text>
              ) : null}
            </View>
          ) : null}

          {balance ? (
            <View style={styles.card}>
              <Text style={styles.label}>{t(S.money.holding)}</Text>
              <Text style={styles.balance}>{xaf(balance.payableXaf)} FCFA</Text>
              {/* The API sends this line in English. Ours says the same. */}
              <Text style={styles.cardBody}>{t(S.money.cashIsYours)}</Text>

              {balance.unpaidFeesXaf > 0 ? (
                <Text style={styles.owing}>
                  {t(S.money.stillToCollect, { amount: xaf(balance.unpaidFeesXaf) })}
                </Text>
              ) : null}

              <Pressable
                onPress={cashOut}
                disabled={!canCashOut}
                accessibilityRole="button"
                accessibilityLabel={t(S.money.sendMomo)}
                style={({ pressed }) => [
                  styles.primary,
                  !canCashOut && styles.primaryDisabled,
                  pressed && styles.primaryPressed,
                ]}
              >
                {cashingOut ? (
                  <ActivityIndicator color={c.onAction} />
                ) : (
                  <Text style={styles.primaryLabel}>{t(S.money.sendMomoLoud)}</Text>
                )}
              </Pressable>

              {balance.payableXaf <= 0 ? (
                <Text style={styles.cardBody}>{t(S.money.nothingToSend)}</Text>
              ) : null}
            </View>
          ) : null}

          {/*
            The record.
            
            He could see a balance and press a button, and nowhere could he
            check what had actually moved — which fee came out on which
            morning, whether last week's cash-out ever landed. This is his
            income; a money screen without a history is where trust goes.
          */}
          <PaymentHistory />
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: c.paper },
  page: { paddingHorizontal: space.lg, gap: space.sm },

  header: { flexDirection: "row" },
  back: { minHeight: touch.min, justifyContent: "center", paddingRight: space.md },
  backLabel: { ...type.body, color: c.action },

  title: { ...type.heading, color: c.ink },
  period: { ...type.secondary, color: c.muted },
  error: { ...type.secondary, color: c.danger },
  loading: { marginTop: space.xxl },

  hero: { flexDirection: "row", alignItems: "baseline", gap: space.sm, marginTop: space.md },
  heroValue: { ...type.fare, color: c.ink },
  heroUnit: { ...type.body, color: c.muted },

  chart: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: space.xs,
    height: BAR_MAX_HEIGHT + 28,
    marginTop: space.md,
  },
  barColumn: { flex: 1, alignItems: "center", gap: space.xs },
  bar: { width: "100%", borderRadius: radius.sm },
  barWorked: { backgroundColor: c.action },
  barIdle: { backgroundColor: c.lineStrong },
  // Hill amber, which appears as text and small marks only — never a surface.
  barGhost: { backgroundColor: c.hill, opacity: 0.45 },
  barDay: { ...type.secondary, color: c.muted },
  barDayGhost: { color: c.hill },
  ghostNote: { ...type.secondary, color: c.hill },

  card: {
    backgroundColor: c.card,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: c.line,
    padding: space.lg,
    gap: space.xs,
    marginTop: space.md,
    ...cardShadow,
  },
  /* The good-week version: tinted, because it is the number worth noticing. */
  vsCard: { backgroundColor: c.actionTint, borderColor: c.actionTint },
  cardTitle: { ...type.body, color: c.ink },
  cardBody: { ...type.secondary, color: c.muted },
  cardFigure: { ...type.bodyPlain, color: c.inkSoft, marginTop: space.sm },

  bonusHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: space.sm },
  bonusTrack: {
    height: 10,
    borderRadius: 5,
    backgroundColor: c.fill,
    marginVertical: space.sm,
    overflow: "visible",
  },
  bonusFill: { height: 10, borderRadius: 5, backgroundColor: c.action },
  bonusMark: {
    position: "absolute",
    top: -3,
    width: 4,
    height: 16,
    marginLeft: -2,
    borderRadius: 2,
    backgroundColor: c.muted,
  },
  bonusMarkOn: { backgroundColor: c.action },
  bonusTierOn: { color: c.actionText },

  label: { ...type.label, color: c.muted },
  balance: { ...type.fareSmall, color: c.ink },
  owing: { ...type.secondary, color: c.hill, marginTop: space.xs },

  primary: { ...primaryButton, backgroundColor: c.action, marginTop: space.md },
  primaryPressed: { backgroundColor: c.actionPressed },
  primaryDisabled: { opacity: 0.4 },
  primaryLabel: { ...type.heading, color: c.onAction, letterSpacing: 0.5 },
});
