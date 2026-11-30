/**
 * The conversation with the desk.
 *
 * One thread per person, kept: what she wrote last week is still here when the
 * answer comes. Our answers arrive on the socket while the screen is open and
 * as a push when it is not; a slow poll covers a socket that dropped on the
 * Soppo climb.
 *
 * Opened from Help, or from a notification. `?tripId=` attaches the ride she
 * was looking at, so the desk knows which one without asking.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { CaretLeftIcon, PaperPlaneRightIcon } from "@/ui/icons";
import { ApiError } from "@/api/client";
import { supportChat, type ChatLine } from "@/api/session";
import { connectSocket } from "@/realtime/socket";
import { Press } from "@/ui/motion";
import { S } from "@/content/strings";
import { useT, type Phrase } from "@/ui/i18n";
import { palette, radius, space, touch, type } from "@/theme";

const c = palette("light");

/** In case the socket is down. An answer within a minute is still an answer. */
const POLL_MS = 30_000;
/** What the server takes. Said by the box running out, not by an error. */
const MAX_MESSAGE = 1000;

/** 14:05, or "12 Sep 14:05" for an older day: when, the way a phone writes it. */
function stamp(iso: string): string {
  const d = new Date(iso);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === new Date().toDateString()) return hm;
  return `${d.getDate()} ${d.toLocaleString("en", { month: "short" })} ${hm}`;
}

function sendError(err: unknown): Phrase {
  if (err instanceof ApiError) {
    if (err.offline) return S.chat.offline;
    if (err.code === "rate_limited") return S.chat.tooMany;
  }
  return S.chat.failed;
}

export default function Chat() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const t = useT();
  const { tripId } = useLocalSearchParams<{ tripId?: string }>();

  const [lines, setLines] = useState<ChatLine[] | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<Phrase | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const scroll = useRef<ScrollView>(null);

  const load = useCallback(async () => {
    try {
      const r = await supportChat.messages();
      setLines(r.messages);
      setWaiting(r.waitingOnUs);
      setError(null);
    } catch {
      setLines((old) => old ?? []);
      setError(S.chat.couldNotLoad);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  // Our answer, the moment it is sent. Fetching again (rather than appending)
  // also tells the server she has read it.
  useEffect(() => {
    let off: (() => void) | undefined;
    void connectSocket().then((socket) => {
      if (!socket) return;
      const onMessage = () => void load();
      socket.on("support:message", onMessage);
      off = () => socket.off("support:message", onMessage);
    });
    return () => off?.();
  }, [load]);

  async function send() {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    try {
      const line = await supportChat.send(body, tripId);
      setLines((old) => [...(old ?? []), line]);
      setWaiting(true);
      setDraft("");
    } catch (err) {
      setError(sendError(err));
    } finally {
      setSending(false);
    }
  }

  const last = lines?.[lines.length - 1];

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        <Press onPress={() => router.back()} accessibilityLabel={t(S.signIn.goBack)} style={styles.back}>
          <CaretLeftIcon size={24} color={c.ink} />
        </Press>
        <Text style={styles.title}>{t(S.chat.title)}</Text>
      </View>

      <ScrollView
        ref={scroll}
        style={styles.flex}
        contentContainerStyle={styles.thread}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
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
        <View style={styles.intro}>
          <Text style={styles.introText}>{t(S.chat.intro)}</Text>
          <Text style={styles.introDanger}>{t(S.chat.danger)}</Text>
        </View>

        {lines === null ? <ActivityIndicator color={c.action} style={styles.loading} /> : null}

        {lines?.map((m) => (
          <View key={m.id} style={[styles.bubbleRow, m.fromUs ? styles.theirs : styles.mine]}>
            <View style={[styles.bubble, m.fromUs ? styles.bubbleUs : styles.bubbleMe]}>
              {m.tripId && !m.fromUs ? <Text style={styles.aboutRide}>{t(S.chat.aboutRide)}</Text> : null}
              <Text style={m.fromUs ? styles.textUs : styles.textMe} selectable>
                {m.body}
              </Text>
            </View>
            <Text style={styles.meta}>
              {m.fromUs ? t(S.chat.us) : t(S.chat.you)} · {stamp(m.createdAt)}
            </Text>
          </View>
        ))}

        {waiting && last && !last.fromUs ? <Text style={styles.waiting}>{t(S.chat.waiting)}</Text> : null}
      </ScrollView>

      {error ? <Text style={styles.error}>{t(error)}</Text> : null}

      <View style={[styles.composer, { paddingBottom: insets.bottom + space.sm }]}>
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          placeholder={t(S.chat.placeholder)}
          placeholderTextColor={c.muted}
          multiline
          maxLength={MAX_MESSAGE}
          accessibilityLabel={t(S.chat.placeholder)}
        />
        <Pressable
          onPress={() => void send()}
          disabled={sending || !draft.trim()}
          accessibilityRole="button"
          accessibilityLabel={t(sending ? S.chat.sending : S.chat.send)}
          style={({ pressed }) => [styles.send, pressed && styles.sendPressed, (sending || !draft.trim()) && styles.off]}
        >
          {sending ? (
            <ActivityIndicator color={c.onAction} />
          ) : (
            <PaperPlaneRightIcon size={22} color={c.onAction} weight="fill" />
          )}
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: c.paper },

  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingBottom: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: c.edge,
    backgroundColor: c.paper,
  },
  back: { width: touch.min, height: touch.min, justifyContent: "center" },
  title: { ...type.titleSmall, color: c.ink },

  thread: { padding: space.lg, gap: space.md },
  loading: { marginTop: space.lg },

  intro: { gap: space.xs, padding: space.md, borderRadius: radius.md, backgroundColor: c.fill },
  introText: { ...type.secondary, lineHeight: 20, color: c.inkSoft },
  introDanger: { ...type.secondaryStrong, color: c.danger },

  bubbleRow: { gap: 4, maxWidth: "85%" },
  mine: { alignSelf: "flex-end", alignItems: "flex-end" },
  theirs: { alignSelf: "flex-start", alignItems: "flex-start" },
  bubble: { paddingVertical: space.sm, paddingHorizontal: space.md, borderRadius: radius.md, gap: 2 },
  bubbleMe: { backgroundColor: c.action, borderBottomRightRadius: 4 },
  bubbleUs: { backgroundColor: c.card, borderWidth: 1, borderColor: c.edge, borderBottomLeftRadius: 4 },
  textMe: { ...type.body, lineHeight: 22, color: c.onAction },
  textUs: { ...type.body, lineHeight: 22, color: c.ink },
  aboutRide: { ...type.label, color: c.onActionSoft },
  meta: { ...type.secondary, fontSize: 12, color: c.muted },

  waiting: { ...type.secondary, color: c.muted, alignSelf: "flex-end", textAlign: "right" },
  error: { ...type.secondary, color: c.danger, paddingHorizontal: space.lg, paddingBottom: space.xs },

  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: c.edge,
    backgroundColor: c.paper,
  },
  input: {
    flex: 1,
    minHeight: 48,
    maxHeight: 140,
    paddingHorizontal: space.md,
    paddingVertical: space.sm + 2,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: c.edge,
    backgroundColor: c.card,
    ...type.body,
    color: c.ink,
  },
  send: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: c.action,
    alignItems: "center",
    justifyContent: "center",
  },
  sendPressed: { backgroundColor: c.actionPressed },
  off: { opacity: 0.45 },
});
