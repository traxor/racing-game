// Unit suites: lobby chat and track voting (v30): server/chat.ts, validate.ts and the client's sanitisers. Pure logic.
import { sanitizeChatHistory, sanitizeChatLine, sanitizeLobby } from "../net/lobbyInfo";
import { CHAT_HISTORY_LINES, CHAT_MAX_CHARS } from "../net/protocol";
import { ChatHistory, ChatRateLimiter, cleanChatText } from "../server/chat";
import { parseClientMessage } from "../server/validate";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function cleaning(r: UnitRecorder): void {
  r.eq("plain text unchanged", cleanChatText("GG everyone"), "GG everyone");
  r.eq(
    "non-strings -> null",
    [cleanChatText(5), cleanChatText(null), cleanChatText({}), cleanChatText(undefined)],
    [null, null, null, null],
  );
  r.eq("empty / blank -> null", [cleanChatText(""), cleanChatText("  \t\n ")], [null, null]);
  r.eq("controls and newlines become spaces", cleanChatText("a\u0000b\nc\td\u009fe\u007ff"), "a b c d e f");
  r.eq("whitespace collapsed and trimmed", cleanChatText("  hi    there \n\n you  "), "hi there you");
  r.eq("bidi overrides and isolates removed", cleanChatText("a\u202eb\u2066c\u2069d\u202ae"), "abcde");
  r.eq("zero-width characters removed", cleanChatText("a\u200bb\u200fc\ufeffd"), "abcd");
  r.eq("only invisible characters -> null", cleanChatText("\u200b\u202e\ufeff"), null);
  r.eq("NFC normalised", cleanChatText("e\u0301"), "\u00e9");
  r.eq("exactly the cap is kept", Array.from(cleanChatText("x".repeat(CHAT_MAX_CHARS))!).length, CHAT_MAX_CHARS);
  r.eq("over the cap is cut", Array.from(cleanChatText("x".repeat(CHAT_MAX_CHARS + 50))!).length, CHAT_MAX_CHARS);
  const emoji = cleanChatText("\u{1F600}".repeat(CHAT_MAX_CHARS + 10))!;
  r.eq("length counts code points (emoji)", Array.from(emoji).length, CHAT_MAX_CHARS);
  r.ok("no lone surrogate after the cut", !/[\ud800-\udbff](?![\udc00-\udfff])/.test(emoji));
}

function limiter(r: UnitRecorder): void {
  const l = new ChatRateLimiter();
  const burst = [0, 0, 0, 0, 0, 0].map(() => l.tryTake(1000));
  r.eq("burst of 5 passes, the 6th is refused", burst, [true, true, true, true, true, false]);
  r.eq("1 s later: still refused", l.tryTake(2000), false);
  r.eq("2 s after the empty bucket: one passes", l.tryTake(3000), true);
  r.eq("then refused again", l.tryTake(3000), false);
  const b = new ChatRateLimiter();
  for (let i = 0; i < 5; i++) b.tryTake(10_000);
  r.eq("time going backwards adds nothing", [b.tryTake(0), b.tryTake(5000)], [false, false]);
  r.eq("... and the clock keeps its latest time", b.tryTake(12_000), true);
  const c = new ChatRateLimiter();
  c.tryTake(0);
  r.eq(
    "a long pause refills to the burst, not beyond",
    [1, 2, 3, 4, 5, 6].map(() => c.tryTake(1e9)),
    [true, true, true, true, true, false],
  );
}

function history(r: UnitRecorder): void {
  const h = new ChatHistory();
  r.eq("empty history", h.snapshot(), []);
  for (let i = 0; i < CHAT_HISTORY_LINES + 7; i++) h.add(1, "A", `m${i}`, i);
  const s = h.snapshot();
  r.eq("ring keeps the last lines", s.length, CHAT_HISTORY_LINES);
  r.eq("oldest kept is the 8th", s[0]!.t, "m7");
  r.eq("ids increase from 1", [s[0]!.id, s[s.length - 1]!.id], [8, CHAT_HISTORY_LINES + 7]);
  s.pop();
  r.eq("snapshot is a copy", h.snapshot().length, CHAT_HISTORY_LINES);
}

const pm = (o: unknown): unknown => parseClientMessage(JSON.stringify(o));

function validation(r: UnitRecorder): void {
  r.eq("chat accepted", pm({ type: "chat", t: "hi" }), { type: "chat", t: "hi" });
  r.eq("chat extra fields dropped", pm({ type: "chat", t: "hi", name: "x" }), { type: "chat", t: "hi" });
  r.eq(
    "chat with no / non-string text rejected",
    [pm({ type: "chat" }), pm({ type: "chat", t: 5 }), pm({ type: "chat", t: null })],
    [null, null, null],
  );
  r.eq(
    "chat at 4x cap accepted, above rejected",
    [
      pm({ type: "chat", t: "x".repeat(CHAT_MAX_CHARS * 4) }) !== null,
      pm({ type: "chat", t: "x".repeat(CHAT_MAX_CHARS * 4 + 1) }),
    ],
    [true, null],
  );
  r.eq("vote with a map id", pm({ type: "vote", mapId: "pinewood-ridge" }), { type: "vote", mapId: "pinewood-ridge" });
  r.eq("vote null clears", pm({ type: "vote", mapId: null }), { type: "vote", mapId: null });
  r.eq(
    "vote with a bad id type / missing rejected",
    [pm({ type: "vote", mapId: 3 }), pm({ type: "vote" }), pm({ type: "vote", mapId: "" })],
    [null, null, null],
  );
}

function sanitising(r: UnitRecorder): void {
  const base = { hostId: 1, mapId: "pinewood-ridge", laps: 3, phase: "lobby" };
  const row = (extra: object) => ({
    id: 1,
    name: "A",
    inRace: true,
    carClass: "striker",
    color: [0.1, 0.1, 0.1],
    ...extra,
  });
  r.eq(
    "known vote kept",
    sanitizeLobby({ ...base, players: [row({ vote: "sunset-canyon" })] })?.players[0]?.vote,
    "sunset-canyon",
  );
  r.eq(
    "unknown vote dropped",
    sanitizeLobby({ ...base, players: [row({ vote: "nope" })] })?.players[0]?.vote,
    undefined,
  );
  r.eq("non-string vote dropped", sanitizeLobby({ ...base, players: [row({ vote: 5 })] })?.players[0]?.vote, undefined);
  r.eq("no vote key stays absent", "vote" in (sanitizeLobby({ ...base, players: [row({})] })?.players[0] ?? {}), false);

  r.eq("chat line passes", sanitizeChatLine({ id: 3, from: 2, name: "Bo", t: "yo", at: 99 }), {
    id: 3,
    from: 2,
    name: "Bo",
    t: "yo",
    at: 99,
  });
  r.eq(
    "chat line text cleaned again",
    sanitizeChatLine({ id: 3, from: 2, name: "Bo", t: "a\u202eb\nc", at: 1 })?.t,
    "ab c",
  );
  r.eq(
    "long name cut",
    Array.from(sanitizeChatLine({ id: 3, from: 2, name: "N".repeat(40), t: "x", at: 1 })!.name).length,
    16,
  );
  r.eq(
    "bad lines rejected",
    [
      sanitizeChatLine(null),
      sanitizeChatLine({ id: "3", from: 2, name: "x", t: "x" }),
      sanitizeChatLine({ id: 1, from: 2, name: "x", t: "" }),
    ],
    [null, null, null],
  );
  r.eq(
    "history keeps good lines only",
    sanitizeChatHistory({ lines: [{ id: 1, from: 1, name: "A", t: "a", at: 1 }, 7, { id: 2 }] }).length,
    1,
  );
  r.eq("history of junk -> empty", [sanitizeChatHistory(null), sanitizeChatHistory({ lines: "x" })], [[], []]);
}

export function chatSuites(): UnitSuite[] {
  return [
    { name: "unit: chat text cleaning", run: cleaning },
    { name: "unit: chat rate limiter", run: limiter },
    { name: "unit: chat history ring", run: history },
    { name: "unit: chat + vote message validation", run: validation },
    { name: "unit: chat + vote client sanitising", run: sanitising },
  ];
}
