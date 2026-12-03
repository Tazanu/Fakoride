/**
 * The support chat, from the desk's side.
 *
 * Left, the conversations: the ones waiting for us first, each with the last
 * thing said. Right, the one open: the whole thread, who it is (and their
 * plate, if a driver), their last few rides — because "the taxi this morning"
 * is the commonest thing anybody writes, and the operator should not have to
 * ask which.
 *
 * Answering sends it to their phone at once. "Nothing to add" is for the
 * "thank you" that needs no reply but should not sit in the waiting list.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, ops, type SupportConversation, type SupportThread } from "@/api";
import { Empty, ErrorLine, Section, Tabs, money, since } from "@/ui/Section";

type Show = "waiting" | "all";

const TABS: { id: Show; label: string }[] = [
  { id: "waiting", label: "Waiting for us" },
  { id: "all", label: "All" },
];

/** While a conversation is open, how often to look for their next message. */
const OPEN_POLL_MS = 5_000;
const LIST_POLL_MS = 10_000;

function clock(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function Support({ onCount }: { onCount: (n: number) => void }) {
  const [show, setShow] = useState<Show>("waiting");
  const [threads, setThreads] = useState<SupportThread[] | null>(null);
  const [waiting, setWaiting] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    try {
      const r = await ops.supportThreads(show);
      setThreads(r.threads);
      setWaiting(r.waiting);
      onCount(r.waiting);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load conversations.");
      setThreads((old) => old ?? []);
    }
  }, [show, onCount]);

  useEffect(() => {
    setThreads(null);
    void loadList();
    const timer = setInterval(() => void loadList(), LIST_POLL_MS);
    return () => clearInterval(timer);
  }, [loadList]);

  return (
    <Section
      title="Support chat"
      line={
        threads === null
          ? "Loading…"
          : waiting === 0
            ? "Nobody is waiting for an answer."
            : `${waiting} ${waiting === 1 ? "person is" : "people are"} waiting for an answer.`
      }
      tabs={<Tabs value={show} onChange={setShow} options={TABS} label="Which conversations" />}
    >
      <ErrorLine>{error}</ErrorLine>
      <div style={styles.split}>
        <div style={styles.list}>
          {threads === null || threads.length === 0 ? (
            <section className="ops-card">
              <Empty loading={threads === null}>
                {show === "waiting" ? "Nothing waiting. Every message has an answer." : "Nobody has written yet."}
              </Empty>
            </section>
          ) : (
            threads.map((t) => (
              <button
                key={t.userId}
                type="button"
                onClick={() => setOpenId(t.userId)}
                style={{
                  ...styles.item,
                  ...(openId === t.userId ? styles.itemOpen : null),
                  ...(t.waitingOnUs ? styles.itemWaiting : null),
                }}
              >
                <div style={styles.itemHead}>
                  <span style={styles.who}>
                    {t.name ?? "No name"}
                    {t.plate ? <span style={styles.plate}> · driver {t.plate}</span> : null}
                  </span>
                  <span style={styles.age}>{since(t.lastMessageAt)}</span>
                </div>
                <div style={styles.preview}>
                  {t.last ? `${t.last.fromUs ? "Us: " : ""}${t.last.body}` : ""}
                </div>
              </button>
            ))
          )}
        </div>

        <div style={styles.pane}>
          {openId ? (
            <Conversation key={openId} userId={openId} onChanged={() => void loadList()} />
          ) : (
            <section className="ops-card">
              <Empty loading={false}>Pick a conversation on the left.</Empty>
            </section>
          )}
        </div>
      </div>
    </Section>
  );
}

function Conversation({ userId, onChanged }: { userId: string; onChanged: () => void }) {
  const [convo, setConvo] = useState<SupportConversation | null>(null);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const count = convo?.messages.length ?? 0;

  const load = useCallback(async () => {
    try {
      setConvo(await ops.supportThread(userId));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load this conversation.");
    }
  }, [userId]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), OPEN_POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [count]);

  async function send() {
    const body = reply.trim();
    if (!body) {
      setError("Write an answer first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await ops.supportReply(userId, body);
      setReply("");
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That did not send.");
    } finally {
      setBusy(false);
    }
  }

  async function done() {
    setBusy(true);
    try {
      await ops.supportDone(userId);
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }

  if (!convo) {
    return (
      <section className="ops-card">
        <Empty loading={!error}>{error ?? ""}</Empty>
      </section>
    );
  }

  const p = convo.person;
  return (
    <article style={styles.card}>
      <header style={styles.convoHead}>
        <div>
          <div style={styles.convoName}>{p.name ?? "No name"}</div>
          <div style={styles.convoMeta}>
            {p.phone}
            {p.plate ? ` · driver, plate ${p.plate}` : " · rider"}
          </div>
        </div>
        {convo.waitingOnUs ? <span style={styles.waitingTag}>Waiting for us</span> : null}
      </header>

      {convo.rides.length > 0 ? (
        <div style={styles.rides}>
          <div style={styles.ridesLabel}>Last rides</div>
          {convo.rides.map((r) => (
            <div key={r.id} style={styles.ride}>
              <span>{clock(r.requestedAt)}</span>
              <span style={{ flex: 1, minWidth: 0 }}>{r.route}</span>
              <span>{money(r.priceXaf)}</span>
              <span>{r.paymentMethod}</span>
              <span>{r.status}</span>
              {r.plate ? <span>{r.plate}</span> : null}
            </div>
          ))}
        </div>
      ) : null}

      <div style={styles.thread}>
        {convo.messages.map((m) => (
          <div key={m.id} style={{ ...styles.line, ...(m.fromUs ? styles.lineUs : styles.lineThem) }}>
            <div style={{ ...styles.bubble, ...(m.fromUs ? styles.bubbleUs : styles.bubbleThem) }}>
              {m.tripId && !m.fromUs ? <div style={styles.about}>About a ride</div> : null}
              {m.body}
            </div>
            <div style={styles.when}>
              {m.fromUs ? "Us" : (p.name ?? "Them")} · {clock(m.createdAt)}
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>

      <label style={styles.field}>
        <span style={styles.label}>Your answer — it goes straight to their phone</span>
        <textarea
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void send();
          }}
          placeholder="We called the driver. Your bag is at Molyko park — ask for Pa Ewane."
          rows={3}
          maxLength={1000}
          disabled={busy}
          className="ops-textarea"
        />
      </label>
      <ErrorLine>{error}</ErrorLine>
      <div style={styles.actions}>
        {convo.waitingOnUs ? (
          <button type="button" onClick={() => void done()} disabled={busy} className="ops-btn">
            Nothing to add
          </button>
        ) : null}
        <button type="button" onClick={() => void send()} disabled={busy} className="ops-btn ops-btn-primary">
          {busy ? "Sending…" : "Send answer"}
        </button>
      </div>
    </article>
  );
}

const styles: Record<string, React.CSSProperties> = {
  split: { display: "grid", gridTemplateColumns: "minmax(240px, 340px) 1fr", gap: 18, alignItems: "start" },
  list: { display: "flex", flexDirection: "column", gap: 8 },
  pane: { minWidth: 0 },

  item: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    padding: "12px 14px",
    borderRadius: 12,
    border: "1px solid var(--c-edge)",
    background: "var(--c-card)",
    textAlign: "left",
    cursor: "pointer",
    font: "inherit",
    color: "inherit",
  },
  itemOpen: { borderColor: "var(--c-action)", boxShadow: "0 0 0 1px var(--c-action)" },
  itemWaiting: { boxShadow: "inset 4px 0 0 var(--c-action)" },
  itemHead: { display: "flex", justifyContent: "space-between", gap: 10 },
  who: { fontWeight: 700, color: "var(--c-ink)" },
  plate: { fontWeight: 500, color: "var(--c-muted)" },
  age: { flexShrink: 0, fontSize: 12, color: "var(--c-muted)" },
  preview: {
    fontSize: 13,
    color: "var(--c-ink-soft)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },

  card: {
    display: "flex",
    flexDirection: "column",
    gap: 14,
    padding: 18,
    borderRadius: 16,
    background: "var(--c-card)",
    border: "1px solid var(--c-edge)",
  },
  convoHead: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 },
  convoName: { fontSize: 18, fontWeight: 700, color: "var(--c-ink)" },
  convoMeta: { marginTop: 3, fontSize: 13, color: "var(--c-muted)" },
  waitingTag: { flexShrink: 0, fontSize: 13, fontWeight: 700, color: "var(--c-action)" },

  rides: { display: "flex", flexDirection: "column", gap: 4, padding: "10px 12px", borderRadius: 12, background: "var(--c-fill)" },
  ridesLabel: { fontSize: 12, fontWeight: 700, color: "var(--c-muted)", textTransform: "uppercase", letterSpacing: 0.4 },
  ride: { display: "flex", flexWrap: "wrap", gap: 12, fontSize: 13, color: "var(--c-ink-soft)" },

  thread: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    maxHeight: 420,
    overflowY: "auto",
    padding: "4px 2px",
  },
  line: { display: "flex", flexDirection: "column", gap: 3, maxWidth: "80%" },
  lineUs: { alignSelf: "flex-end", alignItems: "flex-end" },
  lineThem: { alignSelf: "flex-start", alignItems: "flex-start" },
  bubble: { padding: "9px 12px", borderRadius: 12, fontSize: 15, lineHeight: 1.5, whiteSpace: "pre-wrap" },
  bubbleUs: { background: "var(--c-action)", color: "var(--c-on-action)" },
  bubbleThem: { background: "var(--c-fill)", color: "var(--c-ink)" },
  about: { fontSize: 11, fontWeight: 700, opacity: 0.7, marginBottom: 2 },
  when: { fontSize: 12, color: "var(--c-muted)" },

  field: { display: "flex", flexDirection: "column", gap: 6 },
  label: { fontSize: 13, fontWeight: 600, color: "var(--c-ink-soft)" },
  actions: { display: "flex", justifyContent: "flex-end", gap: 10 },
};
