"use strict";
// Selectively adapted from recovered 1.0.13: dialogue SQL, turn counts and detail cursors.
// No application bootstrap or upstream hosted services are imported.
function historyTableExists(db, table) {
  try {
    return !!db
      .prepare("SELECT 1 FROM hist.sqlite_master WHERE type='table' AND name=?")
      .get(table);
  } catch {
    return false;
  }
}
function isTurnStart(message) {
  const m = message.metadata;
  return (
    message.role === "user" ||
    (message.role === "system" &&
      !!m &&
      (m.turnTrigger === true ||
        m.crossSession === true ||
        (typeof m.agentLifecycle === "object" && m.agentLifecycle !== null)))
  );
}
function Xj(left, right) {
  return Jj(
    String(left.timestamp || ""),
    String(left.id || ""),
    String(right.timestamp || ""),
    String(right.id || ""),
  );
}
function Jj(a02, a03, a04, a05) {
  return a02 !== a04
    ? a02 < a04
      ? -0x1
      : 0x1
    : a05
      ? a03 === a05
        ? 0x0
        : a03 < a05
          ? -0x1
          : 0x1
      : 0x0;
}
function Yj(a02, a03, a04, a05, a06, a07) {
  if (a04) {
    if (a05) {
      if (Jj(a02, a03, a04, a05) < 0x0) return !0x1;
    } else {
      if (a02 < a04) return !0x1;
    }
  }
  if (a06) {
    if (a07) {
      if (Jj(a02, a03, a06, a07) >= 0x0) return !0x1;
    } else {
      if (a02 >= a06) return !0x1;
    }
  }
  return !0x0;
}
const tF = 0x7d0;
const rF = 0x1388;
const aF = "role NOT IN ('tool_use', 'tool_result')";
const sF = "role IN ('tool_use', 'tool_result')";
const nF = "COALESCE(message_uuid, CAST(id AS TEXT))";
// Keep the original full detail; this edition has no upstream per-message raw-text retrieval UI.
const oF = "tool_result";
class Paging {
  ["mapPendingMessage"](a02) {
    const a03 = a02["usageInputTokens"] ?? a02["usage"]?.["inputTokens"],
      a04 = a02["usageOutputTokens"] ?? a02["usage"]?.["outputTokens"];
    return {
      id: a02["id"],
      sessionId: a02["sessionId"],
      role: a02["role"],
      content: a02["content"],
      timestamp: a02["timestamp"] || new Date()["toISOString"](),
      attachments: a02["attachments"],
      toolName: a02["toolName"],
      toolInput: a02["toolInput"],
      toolResult: a02["toolResult"],
      isError: !!a02["isError"],
      thinkingText: a02["thinkingText"],
      usage:
        null != a03 || null != a04
          ? { inputTokens: a03 ?? 0x0, outputTokens: a04 ?? 0x0 }
          : void 0x0,
      toolUseId: a02["toolUseId"],
      metadata: a02["metadata"],
      fileChange: a02["fileChange"],
    };
  }
  ["querySessionTables"](a02, a03, a04, a05, a06, a07) {
    const a08 = !!this["db"]
        [
          "prepare"
        ]("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversation_messages_archive'")
        ["get"](),
      a09 = historyTableExists(this["db"], "conversation_messages");
    if (a08 || a09) {
      const a0b = [
          "SELECT " +
            a03 +
            " FROM conversation_messages WHERE session_id = ?" +
            a04,
        ],
        a0c = [a02, ...a05];
      (a08 &&
        (a0b["push"](
          "SELECT " +
            a03 +
            " FROM conversation_messages_archive WHERE session_id = ?" +
            a04,
        ),
        a0c["push"](a02, ...a05)),
        a09 &&
          (a0b["push"](
            "SELECT\x20" +
              a03 +
              " FROM hist.conversation_messages WHERE session_id = ?" +
              a04,
          ),
          a0c["push"](a02, ...a05)));
      const a0d =
        a0b["join"]("\n             UNION ALL\n             ") +
        "\n             " +
        a06;
      return (a0c["push"](...a07), this["db"]["prepare"](a0d)["all"](...a0c));
    }
    const a0a =
      "SELECT " +
      a03 +
      "\n             FROM conversation_messages\n             WHERE session_id = ?" +
      a04 +
      "\n             " +
      a06;
    return this["db"]["prepare"](a0a)["all"](a02, ...a05, ...a07);
  }
  ["buildCompositeRangeWhere"](a02, a03, a04, a05, a06, a07) {
    const a08 = [],
      a09 = [];
    if (
      (a02 &&
        (a03
          ? (a08["push"](
              " AND (timestamp > ? OR (timestamp = ? AND " + nF + " >= ?))",
            ),
            a09["push"](a02, a02, a03))
          : (a08["push"](" AND timestamp >= ?"), a09["push"](a02))),
      a04 &&
        (a05
          ? (a08["push"](
              " AND (timestamp < ? OR (timestamp = ? AND " + nF + " < ?))",
            ),
            a09["push"](a04, a04, a05))
          : (a08["push"](" AND timestamp < ?"), a09["push"](a04))),
      a06)
    ) {
      const a0a = a07 || "￿";
      (a08["push"](
        " AND (timestamp > ? OR (timestamp = ? AND " + nF + " > ?))",
      ),
        a09["push"](a06, a06, a0a));
    }
    return { sql: a08["join"](""), params: a09 };
  }
  ["aggregateTurnToolCountsInSql"](a02, a03, a04, a05, a06, a07) {
    if (0x0 === a03["length"]) return;
    const a08 = !!this["db"]
        [
          "prepare"
        ]("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversation_messages_archive'")
        ["get"](),
      a09 = historyTableExists(this["db"], "conversation_messages"),
      a0a = this["buildCompositeRangeWhere"](a04, a05, a06, a07),
      a0b = "\x20AND\x20" + sF + a0a["sql"],
      a0c = [
        "SELECT role, timestamp, " +
          nF +
          " AS row_id FROM conversation_messages WHERE session_id = ?" +
          a0b,
      ],
      a0d = [a02, ...a0a["params"]];
    (a08 &&
      (a0c["push"](
        "SELECT role, timestamp, " +
          nF +
          " AS row_id FROM conversation_messages_archive WHERE session_id = ?" +
          a0b,
      ),
      a0d["push"](a02, ...a0a["params"])),
      a09 &&
        (a0c["push"](
          "SELECT role, timestamp, " +
            nF +
            " AS row_id FROM hist.conversation_messages WHERE session_id = ?" +
            a0b,
        ),
        a0d["push"](a02, ...a0a["params"])));
    const a0f = a0c["join"]("\nUNION ALL\n");
    for (let a0g = 0x0; a0g < a03["length"]; a0g += 0x96) {
      const a0h = a03["slice"](a0g, a0g + 0x96),
        a0i = [],
        a0j = [];
      for (let a0m = a0h["length"] - 0x1; a0m >= 0x0; a0m--) {
        const a0n = a0h[a0m],
          a0o = [];
        (a0n["startTimestamp"] &&
          (a0n["startId"]
            ? (a0o["push"](
                "(timestamp > ? OR (timestamp = ? AND row_id >= ?))",
              ),
              a0j["push"](
                a0n["startTimestamp"],
                a0n["startTimestamp"],
                a0n["startId"],
              ))
            : (a0o["push"]("timestamp >= ?"),
              a0j["push"](a0n["startTimestamp"]))),
          a0n["endTimestamp"] &&
            (a0n["endId"]
              ? (a0o["push"](
                  "(timestamp < ? OR (timestamp = ? AND row_id < ?))",
                ),
                a0j["push"](
                  a0n["endTimestamp"],
                  a0n["endTimestamp"],
                  a0n["endId"],
                ))
              : (a0o["push"]("timestamp < ?"),
                a0j["push"](a0n["endTimestamp"]))));
        const a0p = a0o["length"] > 0x0 ? a0o["join"](" AND ") : "1=1";
        a0i["push"]("WHEN " + a0p + " THEN " + (a0g + a0m));
      }
      const a0k =
          "SELECT bucket, COUNT(*) AS total_rows, SUM(CASE WHEN role = 'tool_use' THEN 1 ELSE 0 END) AS tool_use_count\n        FROM (\n          SELECT role, CASE " +
          a0i["join"]("\x20") +
          " ELSE -1 END AS bucket\n          FROM (" +
          a0f +
          ")\n        )\n        WHERE bucket >= 0\n        GROUP BY bucket",
        a0l = this["db"]["prepare"](a0k)["all"](...a0j, ...a0d);
      for (const a0q of a0l) {
        const a0r = a03[a0q["bucket"]];
        a0r &&
          ((a0r["totalToolRows"] += Number(a0q["total_rows"] || 0x0)),
          (a0r["toolUseCount"] += Number(a0q["tool_use_count"] || 0x0)));
      }
    }
  }
  ["getConversationMessagesDialoguePaged"](a02, a03) {
    try {
      const a04 = Number["isFinite"](a03["limit"])
          ? Math["max"](0x1, Math["floor"](a03["limit"]))
          : 0x64,
        a05 = a03["beforeTimestamp"],
        a06 = a03["beforeId"] || "￿",
        a07 = "string" == typeof a05 && a05["length"] > 0x0,
        a08 = Number["isFinite"](a03["recentToolLimit"])
          ? Math["max"](0x0, Math["floor"](a03["recentToolLimit"]))
          : a07
            ? 0x0
            : 0xc8,
        a09 =
          "id, message_uuid, " +
          nF +
          " AS row_id, session_id, role, content, timestamp,\n               attachments, tool_name, tool_input, " +
          oF +
          ",\n               is_error, thinking_text, usage_input_tokens, usage_output_tokens,\n               tool_use_id, file_change, metadata_json";
      let a0a = a07 ? a05 : void 0x0,
        a0b = a07 ? a06 : void 0x0,
        a0c = !0x1,
        a0d = [],
        a0f = !0x1,
        a0g = null;
      const a0h = 0x8;
      for (let a0x = 0x0; a0x < a0h; a0x++) {
        const a0y = "string" == typeof a0a && a0a["length"] > 0x0,
          a0z = a0y
            ? " AND (timestamp < ? OR (timestamp = ? AND " + nF + "\x20<\x20?))"
            : "",
          a0A = a0y ? [a0a, a0a, a0b || "￿"] : [],
          a0B = this["querySessionTables"](
            a02,
            a09,
            "\x20AND\x20" + aF + a0z,
            a0A,
            "ORDER BY timestamp DESC, row_id DESC LIMIT ?",
            [a04 + 0x1],
          );
        (a0B["length"] > 0x0 && (a0f = !0x0), (a0c = a0B["length"] > a04));
        const a0C = a0c ? a0B["slice"](0x0, a04) : a0B;
        if (a0C["length"] > 0x0) {
          const a0D = a0C[a0C["length"] - 0x1];
          a0g = {
            timestamp: a0D["timestamp"],
            id: a0D["message_uuid"] || String(a0D["id"]),
          };
        }
        if (
          ((a0d = a0C["filter"]((a0E) => !this["isSessionMemoryJsonRow"](a0E))
            ["reverse"]()
            ["map"]((a0E) => this["mapConversationRow"](a0E))),
          a0d["length"] > 0x0 || !a0c || !a0g)
        )
          break;
        ((a0a = a0g["timestamp"]), (a0b = a0g["id"]));
      }
      if (
        !a0f &&
        0x0 ===
          this["querySessionTables"](
            a02,
            "1 AS ok",
            "\x20AND\x20" + aF,
            [],
            "LIMIT 1",
            [],
          )["length"]
      ) {
        const a0E = a07 ? a04 : Math["max"](0x1, a08 || a04);
        const before = a03.beforeTimestamp;
        const beforeId = a03.beforeId || '\uffff';
        const rows = this.querySessionTables(a02, a09,
          before ? ' AND (timestamp < ? OR (timestamp = ? AND ' + nF + ' < ?))' : '',
          before ? [before, before, beforeId] : [],
          'ORDER BY timestamp DESC, row_id DESC LIMIT ?', [a0E + 1]);
        const hasMore = rows.length > a0E;
        let messages = rows.slice(0,a0E).reverse().map(row=>this.mapConversationRow(row));
        if(!before) {
          const known = new Set(messages.map(message=>message.id));
          const first = messages[0];
          const pending = this.pendingMessages.filter(message=>message.sessionId===a02 && !known.has(message.id) && (!hasMore || !first || Xj(message,first)>=0)).map(message=>this.mapPendingMessage(message));
          messages = [...messages,...pending].sort(Xj);
        }
        return {messages,hasMore,oldestCursor:messages[0] ? {timestamp:messages[0].timestamp,id:messages[0].id} : null,turnToolSummaries:[]};
      }
      let a0i =
        a0d["length"] > 0x0
          ? { timestamp: a0d[0x0]["timestamp"], id: a0d[0x0]["id"] }
          : a0g;
      if (!a07 && this["pendingMessages"]["length"] > 0x0) {
        const a0F = new Set(a0d["map"]((a0H) => a0H["id"])),
          a0G = this["pendingMessages"]
            ["filter"](
              (a0H) =>
                a0H["sessionId"] === a02 && a0H["id"] && !a0F["has"](a0H["id"]),
            )
            ["filter"](
              (a0H) =>
                "tool_use" !== a0H["role"] && "tool_result" !== a0H["role"],
            )
            ["filter"](
              (a0H) =>
                !this["isSessionMemoryJsonRow"]({
                  role: a0H["role"],
                  content: a0H["content"],
                  thinkingText: a0H["thinkingText"],
                  toolResult: a0H["toolResult"],
                }),
            )
            ["map"]((a0H) => this["mapPendingMessage"](a0H))
            ["filter"](
              (a0H) =>
                !a0c ||
                !a0i ||
                Jj(a0H["timestamp"], a0H["id"], a0i["timestamp"], a0i["id"]) >=
                  0x0,
            );
        a0G["length"] > 0x0 &&
          ((a0d = [...a0d, ...a0G]["sort"](Xj)),
          a0i ||
            (a0i = { timestamp: a0d[0x0]["timestamp"], id: a0d[0x0]["id"] }));
      }
      if (0x0 === a0d["length"])
        return {
          messages: [],
          hasMore: a0c,
          oldestCursor: a0i,
          turnToolSummaries: [],
        };
      let a0j = null;
      if (a0c && "user" !== a0d[0x0]["role"]) {
        const a0H = a0d[0x0],
          a0I = this["querySessionTables"](
            a02,
            "id, message_uuid, " + nF + " AS row_id, timestamp",
            " AND role = 'user' AND (timestamp < ? OR (timestamp = ? AND " +
              nF +
              " < ?))",
            [a0H["timestamp"], a0H["timestamp"], a0H["id"]],
            "ORDER BY timestamp DESC, row_id DESC LIMIT 1",
            [],
          )[0x0];
        if (a0I) {
          const a0J = a0I["message_uuid"] || String(a0I["id"]),
            a0K = this["querySessionTables"](
              a02,
              a09,
              " AND " +
                aF +
                "\n              AND (timestamp < ? OR (timestamp = ? AND " +
                nF +
                " < ?))\n              AND (timestamp > ? OR (timestamp = ? AND " +
                nF +
                " >= ?))",
              [
                a0H["timestamp"],
                a0H["timestamp"],
                a0H["id"],
                a0I["timestamp"],
                a0I["timestamp"],
                a0J,
              ],
              "ORDER BY timestamp DESC, row_id DESC LIMIT ?",
              [0x97],
            );
          if (a0K["length"] > 0x0 && a0K["length"] <= 0x96) {
            const a0L = a0K["filter"](
              (a0M) => !this["isSessionMemoryJsonRow"](a0M),
            )
              ["reverse"]()
              ["map"]((a0M) => this["mapConversationRow"](a0M));
            if (a0L["length"] > 0x0) {
              const a0M = new Set(a0d["map"]((a0P) => a0P["id"]));
              a0d = [...a0L["filter"]((a0P) => !a0M["has"](a0P["id"])), ...a0d];
              const a0N = a0d[0x0];
              a0i = { timestamp: a0N["timestamp"], id: a0N["id"] };
              const a0O = this["querySessionTables"](
                a02,
                "1\x20AS\x20ok",
                " AND " +
                  aF +
                  " AND (timestamp < ? OR (timestamp = ? AND " +
                  nF +
                  " < ?))",
                [a0N["timestamp"], a0N["timestamp"], a0N["id"]],
                "LIMIT 1",
                [],
              );
              a0c = a0O["length"] > 0x0;
            }
          } else a0j = a0J;
        }
      }
      const a0k = a0d[0x0],
        a0l = a0i || { timestamp: a0k["timestamp"], id: a0k["id"] },
        a0m = a07 ? a05 : null,
        a0n = (a07 && a03["beforeId"]) || null,
        a0o = [];
      let a0p = !0x1;
      const a0q = [];
      for (let a0P = 0x0; a0P < a0d["length"]; a0P++)
        isTurnStart(a0d[a0P]) && a0q["push"](a0P);
      if (0x0 === a0q["length"])
        a0o["push"]({
          turnId: a0j || "__orphan__",
          startTimestamp: a0c ? a0l["timestamp"] : "",
          startId: a0c ? a0l["id"] : null,
          endTimestamp: a0m,
          endId: a0n,
          toolUseCount: 0x0,
          totalToolRows: 0x0,
          loadedToolRows: 0x0,
        });
      else {
        const a0Q = a0d[a0q[0x0]];
        a0q[0x0] > 0x0
          ? a0o["push"]({
              turnId: a0j || "__orphan__",
              startTimestamp: a0c ? a0l["timestamp"] : "",
              startId: a0c ? a0l["id"] : null,
              endTimestamp: a0Q["timestamp"],
              endId: a0Q["id"],
              toolUseCount: 0x0,
              totalToolRows: 0x0,
              loadedToolRows: 0x0,
            })
          : a0c ||
            ((a0p = !0x0),
            a0o["push"]({
              turnId: "__orphan__",
              startTimestamp: "",
              startId: null,
              endTimestamp: a0Q["timestamp"],
              endId: a0Q["id"],
              toolUseCount: 0x0,
              totalToolRows: 0x0,
              loadedToolRows: 0x0,
            }));
        for (let a0R = 0x0; a0R < a0q["length"]; a0R++) {
          const a0S = a0d[a0q[a0R]],
            a0T = a0R + 0x1 < a0q["length"] ? a0d[a0q[a0R + 0x1]] : null;
          a0o["push"]({
            turnId: a0S["id"],
            startTimestamp: a0S["timestamp"],
            startId: a0S["id"],
            endTimestamp: a0T ? a0T["timestamp"] : a0m,
            endId: a0T ? a0T["id"] : a0n,
            toolUseCount: 0x0,
            totalToolRows: 0x0,
            loadedToolRows: 0x0,
          });
        }
      }
      const a0r = a0o[0x0]?.["startTimestamp"] || "",
        a0s = a0o[0x0]?.["startId"] ?? null;
      this["aggregateTurnToolCountsInSql"](a02, a0o, a0r, a0s, a0m, a0n);
      let a0t = [];
      if (!a07 && this["pendingMessages"]["length"] > 0x0) {
        const a0U = this["pendingMessages"]
          ["filter"](
            (a0V) =>
              a0V["sessionId"] === a02 &&
              a0V["id"] &&
              ("tool_use" === a0V["role"] || "tool_result" === a0V["role"]),
          )
          ["map"]((a0V) => this["mapPendingMessage"](a0V))
          ["filter"]((a0V) =>
            Yj(a0V["timestamp"], a0V["id"], a0r, a0s, a0m, a0n),
          );
        if (a0U["length"] > 0x0) {
          const a0V = new Set(),
            a0W = a0U["map"]((a0Z) => a0Z["id"]),
            a0X = a0W["map"](() => "?")["join"](",\x20"),
            a0Y = this["querySessionTables"](
              a02,
              nF + " AS row_id",
              " AND " + nF + "\x20IN\x20(" + a0X + ")",
              a0W,
              "",
              [],
            );
          for (const a0Z of a0Y) a0V["add"](String(a0Z["row_id"] || ""));
          a0t = a0U["filter"]((a10) => !a0V["has"](a10["id"]));
          for (const a10 of a0t)
            for (let a11 = a0o["length"] - 0x1; a11 >= 0x0; a11--) {
              const a12 = a0o[a11];
              if (
                Yj(
                  a10["timestamp"],
                  a10["id"],
                  a12["startTimestamp"],
                  a12["startId"],
                  a12["endTimestamp"],
                  a12["endId"],
                )
              ) {
                ((a12["totalToolRows"] += 0x1),
                  "tool_use" === a10["role"] && (a12["toolUseCount"] += 0x1));
                break;
              }
            }
        }
      }
      a0p &&
        "__orphan__" === a0o[0x0]?.["turnId"] &&
        0x0 === a0o[0x0]["totalToolRows"] &&
        a0o["shift"]();
      const a0u = new Map(),
        a0v = a0o[a0o["length"] - 0x1];
      if (!a07 && a08 > 0x0 && a0v && a0v["totalToolRows"] > 0x0) {
        const a13 = this["buildCompositeRangeWhere"](
          a0v["startTimestamp"],
          a0v["startId"],
          a0v["endTimestamp"],
          a0v["endId"],
        );
        let a14 = this["querySessionTables"](
          a02,
          a09,
          " AND " + sF + a13["sql"],
          a13["params"],
          "ORDER BY timestamp DESC, row_id DESC LIMIT ?",
          [a08],
        )
          ["reverse"]()
          ["map"]((a15) => this["mapConversationRow"](a15));
        if (a0t["length"] > 0x0) {
          const a15 = new Set(a14["map"]((a17) => a17["id"])),
            a16 = a0t["filter"](
              (a17) =>
                !a15["has"](a17["id"]) &&
                Yj(
                  a17["timestamp"],
                  a17["id"],
                  a0v["startTimestamp"],
                  a0v["startId"],
                  a0v["endTimestamp"],
                  a0v["endId"],
                ),
            );
          a16["length"] > 0x0 &&
            ((a14 = [...a14, ...a16]["sort"](Xj)),
            a14["length"] > a08 && (a14 = a14["slice"](a14["length"] - a08)));
        }
        for (const a17 of a14) a0u["set"](a17["id"], a17);
      }
      if (
        a0o["reduce"]((a18, a19) => a18 + a19["totalToolRows"], 0x0) >
        a0u["size"]
      ) {
        const a18 = this["buildCompositeRangeWhere"](a0r, a0s, a0m, a0n),
          a19 = this["querySessionTables"](
            a02,
            a09,
            " AND role = 'tool_use' AND LOWER(COALESCE(tool_name, '')) IN ('askuserquestion', 'ask_user_question', 'ask_user_questions', 'ask_question', 'question', 'exitplanmode', 'exit_plan_mode')" +
              a18["sql"],
            a18["params"],
            "ORDER BY timestamp ASC, row_id ASC LIMIT 100",
            [],
          );
        if (a19["length"] > 0x0) {
          const a1a = [];
          for (const a1b of a19) {
            const a1c = this["mapConversationRow"](a1b);
            (a0u["set"](a1c["id"], a1c),
              a1c["toolUseId"] && a1a["push"](a1c["toolUseId"]));
          }
          if (a1a["length"] > 0x0) {
            const a1d = [...new Set(a1a)],
              a1f = a1d["map"](() => "?")["join"](",\x20"),
              a1g = this["querySessionTables"](
                a02,
                a09,
                " AND role = 'tool_result' AND tool_use_id IN (" +
                  a1f +
                  ")" +
                  a18["sql"],
                [...a1d, ...a18["params"]],
                "ORDER BY timestamp ASC, row_id ASC",
                [],
              );
            for (const a1h of a1g) {
              const a1i = this["mapConversationRow"](a1h);
              a0u["set"](a1i["id"], a1i);
            }
          }
        }
      }
      const a0w = Array["from"](a0u["values"]());
      for (const a1j of a0w)
        for (let a1k = a0o["length"] - 0x1; a1k >= 0x0; a1k--) {
          const a1l = a0o[a1k];
          if (
            Yj(
              a1j["timestamp"],
              a1j["id"],
              a1l["startTimestamp"],
              a1l["startId"],
              a1l["endTimestamp"],
              a1l["endId"],
            )
          ) {
            a1l["loadedToolRows"] += 0x1;
            break;
          }
        }
      return {
        messages: a0w["length"] > 0x0 ? [...a0d, ...a0w]["sort"](Xj) : a0d,
        hasMore: a0c,
        oldestCursor: a0l,
        turnToolSummaries: a0o,
      };
    } catch (a1m) {
      return (
        console["warn"](
          "[Database] getConversationMessagesDialoguePaged error:",
          a1m,
        ),
        {
          messages: [],
          hasMore: !0x1,
          oldestCursor: null,
          turnToolSummaries: [],
          error: String(a1m?.message || a1m),
        }
      );
    }
  }
  ["getConversationTurnTools"](a02, a03 = {}) {
    if (!this["db"])
      return {
        messages: [],
        hasMore: !0x1,
        nextCursor: null,
        error: "Database unavailable",
      };
    try {
      const a04 = Number["isFinite"](a03["limit"])
          ? Math["max"](0x1, Math["min"](rF, Math["floor"](a03["limit"])))
          : tF,
        a05 =
          "string" == typeof a03["startTimestamp"] &&
          a03["startTimestamp"]["length"] > 0x0
            ? a03["startTimestamp"]
            : "",
        a06 = a03["startId"] ?? null,
        a07 =
          "string" == typeof a03["endTimestamp"] &&
          a03["endTimestamp"]["length"] > 0x0
            ? a03["endTimestamp"]
            : null,
        a08 = a03["endId"] ?? null,
        a09 =
          "string" == typeof a03["afterTimestamp"] &&
          a03["afterTimestamp"]["length"] > 0x0
            ? a03["afterTimestamp"]
            : "",
        a0a = a03["afterId"] ?? null,
        a0b = this["buildCompositeRangeWhere"](a05, a06, a07, a08, a09, a0a),
        a0c =
          "id, message_uuid, " +
          nF +
          " AS row_id, session_id, role, content, timestamp,\n               attachments, tool_name, tool_input, " +
          oF +
          ",\n               is_error, thinking_text, usage_input_tokens, usage_output_tokens,\n               tool_use_id, file_change, metadata_json",
        a0d = this["querySessionTables"](
          a02,
          a0c,
          " AND " + sF + a0b["sql"],
          a0b["params"],
          "ORDER BY timestamp ASC, row_id ASC LIMIT ?",
          [a04 + 0x1],
        ),
        a0f = a0d["length"] > a04;
      let a0g = (a0f ? a0d["slice"](0x0, a04) : a0d)["map"]((a0k) =>
        this["mapConversationRow"](a0k),
      );
      if (this["pendingMessages"]["length"] > 0x0) {
        const a0k = new Set(a0g["map"]((a0m) => a0m["id"])),
          a0l = this["pendingMessages"]
            ["filter"](
              (a0m) =>
                a0m["sessionId"] === a02 && a0m["id"] && !a0k["has"](a0m["id"]),
            )
            ["filter"](
              (a0m) =>
                "tool_use" === a0m["role"] || "tool_result" === a0m["role"],
            )
            ["map"]((a0m) => this["mapPendingMessage"](a0m))
            ["filter"]((a0m) =>
              Yj(a0m["timestamp"], a0m["id"], a05, a06, a07, a08),
            )
            ["filter"](
              (a0m) =>
                !a09 || Jj(a0m["timestamp"], a0m["id"], a09, a0a || "￿") > 0x0,
            );
        a0l["length"] > 0x0 && (a0g = [...a0g, ...a0l]["sort"](Xj));
      }
      const a0h = a0f || a0g["length"] > a04,
        a0i = a0g["length"] > a04 ? a0g["slice"](0x0, a04) : a0g,
        a0j = a0i[a0i["length"] - 0x1];
      return {
        messages: a0i,
        hasMore: a0h,
        nextCursor:
          a0h && a0j?.["timestamp"] && a0j?.["id"]
            ? { timestamp: a0j["timestamp"], id: a0j["id"] }
            : null,
      };
    } catch (a0m) {
      const a0n = a0m instanceof Error ? a0m["message"] : String(a0m);
      return (
        console["warn"]("[Database] getConversationTurnTools error:", a0m),
        { messages: [], hasMore: !0x1, nextCursor: null, error: a0n }
      );
    }
  }
}

const facades = new WeakMap();
function facade(repository) {
  if (!facades.has(repository)) {
    const result = Object.create(repository);
    const methods = Object.getOwnPropertyDescriptors(Paging.prototype);
    delete methods.constructor;
    Object.defineProperties(result, methods);
    facades.set(repository, result);
  }
  return facades.get(repository);
}
function dialoguePage(repository, sessionId, options = {}) {
  if (!repository.db) throw Error("Database unavailable");
  return facade(repository).getConversationMessagesDialoguePaged(sessionId, {
    ...options,
    limit: Math.min(250, Math.max(1, options.limit || 100)),
    recentToolLimit: Math.min(200, Math.max(0, options.recentToolLimit ?? 200)),
  });
}
function turnTools(repository, sessionId, options = {}) {
  return facade(repository).getConversationTurnTools(sessionId, {
    ...options,
    limit: Math.min(500, Math.max(1, options.limit || 200)),
  });
}
module.exports = { dialoguePage, turnTools, compareMessages: Xj };
