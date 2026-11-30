/**
 * Invite a friend.
 *
 * In Buea a ride app spreads the way a good mechanic does: somebody tells
 * somebody. This screen gives that a reward on both ends — her code, which a
 * friend enters before a first ride, and money off her next ride once that
 * friend has ridden. Fako pays for it; the driver's fare never changes.
 *
 * Only on rides paid by MoMo or Orange Money, and the screen says so in its
 * first sentence, so nobody finds out at the kerb with cash in hand.
 *
 * A new rider sees the other half too: "Did a friend give you a code?" — only
 * until her first ride, and only once.
 */

import { useCallback, useEffect, useState } from "react";
import { Platform, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { CaretLeftIcon, GiftIcon, ShareNetworkIcon } from "@/ui/icons";
import { ApiError } from "@/api/client";
import { invites, type InviteState } from "@/api/rider";
import { Press } from "@/ui/motion";
import { S } from "@/content/strings";
import { useT, type Phrase } from "@/ui/i18n";
import { palette, radius, space, touch, type, xaf } from "@/theme";

const c = palette("light");

function redeemError(err: unknown): Phrase {
  if (!(err instanceof ApiError)) return S.invite.failed;
  switch (err.code) {
    case "invite_not_found":
      return S.invite.notFound;
    case "own_code":
      return S.invite.ownCode;
    case "not_new":
      return S.invite.tooLate;
    case "already_invited":
      return S.invite.already;
    case "invites_off":
      return S.invite.off;
    default:
      return S.invite.failed;
  }
}

export default function Invite() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const t = useT();

  const [state, setState] = useState<InviteState | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; good: boolean } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      setState(await invites.mine());
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function share() {
    if (!state?.code) return;
    const text = t(S.invite.shareText, { code: state.code });
    try {
      await Share.share({ message: text });
    } catch {
      // A browser with no share sheet: copy it instead, and say so.
      if (Platform.OS === "web" && typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(text).catch(() => undefined);
        setCopied(true);
      }
    }
  }

  async function redeem() {
    const typed = code.trim();
    if (!typed || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await invites.redeem(typed);
      setMessage({
        text: r.inviterName ? t(S.invite.used, { name: r.inviterName }) : t(S.invite.usedNoName),
        good: true,
      });
      setCode("");
      await load();
    } catch (err) {
      setMessage({ text: t(redeemError(err)), good: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView
      style={styles.flex}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[
        styles.page,
        { paddingTop: insets.top + space.sm, paddingBottom: insets.bottom + space.xxl },
      ]}
    >
      <Press onPress={() => router.back()} accessibilityLabel={t(S.signIn.goBack)} style={styles.back}>
        <CaretLeftIcon size={24} color={c.ink} />
      </Press>

      <Text style={styles.h1}>{t(S.invite.title)}</Text>

      {state === null ? (
        <Text style={styles.quiet}>{t(loadError ? S.invite.failed : S.invite.loading)}</Text>
      ) : !state.enabled ? (
        <Text style={styles.quiet}>{t(S.invite.off)}</Text>
      ) : (
        <>
          <Text style={styles.lead}>{t(S.invite.how, { n: xaf(state.rewardXaf) })}</Text>
          {state.firstRideXaf > 0 ? (
            <Text style={styles.quietSmall}>{t(S.invite.theyGet, { n: xaf(state.firstRideXaf) })}</Text>
          ) : null}

          <View style={styles.codeCard}>
            <Text style={styles.codeLabel}>{t(S.invite.yourCode)}</Text>
            <Text style={styles.code} selectable accessibilityLabel={state.code?.split("").join(" ")}>
              {state.code}
            </Text>
            <Pressable
              onPress={() => void share()}
              accessibilityRole="button"
              style={({ pressed }) => [styles.cta, pressed && styles.ctaPressed]}
            >
              <ShareNetworkIcon size={20} color={c.onAction} weight="bold" />
              <Text style={styles.ctaLabel}>{t(S.invite.share)}</Text>
            </Pressable>
            {copied ? <Text style={styles.copied}>{t(S.invite.copied)}</Text> : null}
          </View>

          <View style={styles.stats}>
            <Stat label={t(S.invite.invited)} value={`${state.invitedCount}`} />
            <Stat label={t(S.invite.rewarded)} value={`${state.rewardedCount}`} />
          </View>

          {state.creditXaf > 0 ? (
            <View style={styles.credit}>
              <GiftIcon size={22} color={c.actionText} weight="fill" />
              <View style={styles.grow}>
                <Text style={styles.creditAmount}>{xaf(state.creditXaf)} FCFA</Text>
                <Text style={styles.creditWhy}>{t(S.invite.credit)}</Text>
              </View>
            </View>
          ) : null}

          {state.canRedeem ? (
            <View style={styles.redeem}>
              <Text style={styles.label}>{t(S.invite.haveCode)}</Text>
              <View style={styles.redeemRow}>
                <TextInput
                  style={styles.input}
                  value={code}
                  onChangeText={(v) => setCode(v.toUpperCase())}
                  placeholder={t(S.invite.codePlaceholder)}
                  placeholderTextColor={c.muted}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  maxLength={12}
                  returnKeyType="done"
                  onSubmitEditing={() => void redeem()}
                  accessibilityLabel={t(S.invite.haveCode)}
                />
                <Pressable
                  onPress={() => void redeem()}
                  disabled={busy || !code.trim()}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.use,
                    pressed && styles.ctaPressed,
                    (busy || !code.trim()) && styles.off,
                  ]}
                >
                  <Text style={styles.ctaLabel}>{t(S.invite.useCode)}</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {message ? (
            <Text style={[styles.message, message.good ? styles.good : styles.bad]}>{message.text}</Text>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: c.paper },
  page: { paddingHorizontal: space.xl, gap: space.md },
  grow: { flex: 1 },

  back: { width: touch.min, height: touch.min, justifyContent: "center", marginLeft: -space.sm },
  h1: { ...type.title, color: c.ink },
  lead: { ...type.body, lineHeight: 24, color: c.inkSoft },
  quiet: { ...type.body, lineHeight: 24, color: c.muted, marginTop: space.sm },
  quietSmall: { ...type.secondary, color: c.muted, marginTop: -space.xs },

  codeCard: {
    gap: space.sm,
    padding: space.lg,
    borderRadius: radius.md,
    backgroundColor: c.card,
    borderWidth: 1,
    borderColor: c.edge,
    alignItems: "center",
  },
  codeLabel: { ...type.label, color: c.muted },
  code: { ...type.plate, fontSize: 34, letterSpacing: 6, color: c.ink, paddingVertical: space.xs },
  cta: {
    alignSelf: "stretch",
    minHeight: 52,
    flexDirection: "row",
    gap: space.sm,
    borderRadius: radius.md,
    backgroundColor: c.action,
    alignItems: "center",
    justifyContent: "center",
  },
  ctaPressed: { backgroundColor: c.actionPressed },
  ctaLabel: { ...type.button, color: c.onAction },
  copied: { ...type.secondary, color: c.actionText },
  off: { opacity: 0.45 },

  stats: { flexDirection: "row", gap: space.md },
  stat: {
    flex: 1,
    gap: 2,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: c.fill,
  },
  statValue: { ...type.titleSmall, color: c.ink, fontVariant: ["tabular-nums"] },
  statLabel: { ...type.secondary, color: c.muted },

  credit: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: c.actionTint,
    borderWidth: 1,
    borderColor: c.actionTintEdge,
  },
  creditAmount: { ...type.bodyStrong, color: c.ink },
  creditWhy: { ...type.secondary, color: c.inkSoft },

  redeem: { gap: space.sm, marginTop: space.sm },
  label: { ...type.label, color: c.inkSoft },
  redeemRow: { flexDirection: "row", gap: space.sm },
  input: {
    flex: 1,
    minHeight: 52,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: c.edge,
    backgroundColor: c.card,
    ...type.bodyStrong,
    letterSpacing: 2,
    color: c.ink,
  },
  use: {
    minHeight: 52,
    paddingHorizontal: space.lg,
    borderRadius: radius.md,
    backgroundColor: c.action,
    alignItems: "center",
    justifyContent: "center",
  },

  message: { ...type.secondary, lineHeight: 20 },
  good: { color: c.actionText },
  bad: { color: c.danger },
});
