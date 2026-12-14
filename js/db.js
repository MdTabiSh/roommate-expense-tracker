/*
 * db.js - Supabase data layer for the Roommate Expense Tracker.
 *
 * The public AppDB contract is kept compatible with app.js and the Database Inspector.
 */

(function () {
  let client = null;
  let mode = "mock"; // "mock" | "supabase" | "offline"
  let statusMessage = "In-memory starter data - configure Supabase to enable live storage.";
  let lastLog = { ok: true, action: "INIT", message: "Database layer not initialized." };

  function recordLog(ok, action, message) {
    lastLog = { ok, action, message, at: new Date().toLocaleTimeString() };
  }

  function normalizeSupabaseUrl(value) {
    return String(value || "")
      .trim()
      .replace(/\/rest\/v1\/?$/i, "")
      .replace(/\/+$/, "");
  }

  function normalizeError(error) {
    return {
      code: error && error.code ? String(error.code) : "SUPABASE_ERROR",
      message: error && error.message ? error.message : "Database operation failed.",
      details: error && error.details ? error.details : ""
    };
  }

  function mutationError(error, action) {
    const normalized = normalizeError(error);
    recordLog(false, action, normalized.message);
    return { ok: false, error: normalized };
  }

  window.AppDB = {
    async init() {
      const cfg = window.APP_CONFIG || {};
      const supabaseUrl = normalizeSupabaseUrl(cfg.SUPABASE_URL);
      const supabaseKey = cfg.SUPABASE_ANON_KEY;

      if (!supabaseUrl || !supabaseKey) {
        mode = "mock";
        statusMessage = "In-memory starter data - configure window.APP_CONFIG to enable Supabase.";
        recordLog(true, "INIT", statusMessage);
        return { mode, message: statusMessage };
      }

      if (!window.supabase || typeof window.supabase.createClient !== "function") {
        mode = "offline";
        statusMessage = "Supabase is configured, but the Supabase JavaScript client could not be loaded.";
        recordLog(false, "INIT", statusMessage);
        return { mode, message: statusMessage };
      }

      try {
        client = window.supabase.createClient(supabaseUrl, supabaseKey);
        const { error } = await client.from("roommates").select("id").limit(1);

        if (error) {
          mode = "offline";
          statusMessage = "Supabase is unreachable or the database is not ready.";
          recordLog(false, "INIT", `${statusMessage} ${normalizeError(error).message}`);
        } else {
          mode = "supabase";
          statusMessage = "Connected to live Supabase.";
          recordLog(true, "INIT", statusMessage);
        }
      } catch (error) {
        mode = "offline";
        statusMessage = "Supabase is unreachable or the database is not ready.";
        recordLog(false, "INIT", `${statusMessage} ${normalizeError(error).message}`);
      }

      return { mode, message: statusMessage };
    },

    getStatus() {
      return { mode, message: statusMessage, lastLog };
    },

    async getAll() {
      if (!client) {
        return {
          ok: false,
          error: {
            code: "NO_SUPABASE_CLIENT",
            message: "Supabase is not configured or is unavailable.",
            details: ""
          }
        };
      }

      try {
        const [roommatesRes, expensesRes, splitsRes] = await Promise.all([
          client.from("roommates").select("*").order("id", { ascending: true }),
          client.from("expenses").select("*").order("id", { ascending: true }),
          client.from("expense_splits").select("*").order("id", { ascending: true })
        ]);

        const firstError = roommatesRes.error || expensesRes.error || splitsRes.error;
        if (firstError) {
          mode = "offline";
          statusMessage = "Supabase is unreachable or the database is not ready.";
          return mutationError(firstError, "SELECT tables");
        }

        mode = "supabase";
        recordLog(true, "SELECT tables", "Loaded roommates, expenses, and expense_splits.");
        return {
          ok: true,
          data: {
            roommates: roommatesRes.data || [],
            expenses: expensesRes.data || [],
            expense_splits: splitsRes.data || []
          }
        };
      } catch (error) {
        mode = "offline";
        statusMessage = "Supabase is unreachable or the database is not ready.";
        return mutationError(error, "SELECT tables");
      }
    },

    async createRoommate({ name, email, room_label }) {
      if (!client) return mutationError({ message: "Supabase is not configured." }, "INSERT roommates");

      const row = {
        name: (name || "").trim(),
        email: (email || "").trim(),
        room_label: (room_label || "").trim()
      };

      const { data, error } = await client
        .from("roommates")
        .insert(row)
        .select()
        .single();

      if (error) return mutationError(error, "INSERT roommates");
      recordLog(true, "INSERT roommates", `Added roommate #${data.id} (${data.name || "unnamed"}).`);
      return { ok: true, data };
    },

    async renameRoommate(id, newName) {
      if (!client) return mutationError({ message: "Supabase is not configured." }, "UPDATE roommates");

      const { data, error } = await client
        .from("roommates")
        .update({ name: (newName || "").trim() })
        .eq("id", id)
        .select()
        .single();

      if (error) return mutationError(error, "UPDATE roommates");
      recordLog(true, "UPDATE roommates", `Renamed roommate #${data.id} to "${data.name}".`);
      return { ok: true, data };
    },

    async deleteRoommate(id) {
      if (!client) return mutationError({ message: "Supabase is not configured." }, "DELETE roommates");

      const { error } = await client.from("roommates").delete().eq("id", id);
      if (error) return mutationError(error, "DELETE roommates");
      recordLog(true, "DELETE roommates", `Deleted roommate #${id}.`);
      return { ok: true };
    },

    async createExpense({ paid_by, description, category, amount, expense_date, split_roommate_ids }) {
      if (!client) return mutationError({ message: "Supabase is not configured." }, "INSERT expenses");

      const parsedAmount = amount === "" || amount === null || amount === undefined ? null : Number(amount);
      const parsedPayer = paid_by === "" || paid_by === null || paid_by === undefined ? null : Number(paid_by);
      const expenseRow = {
        paid_by: parsedPayer,
        description: (description || "").trim(),
        category: (category || "").trim(),
        amount: parsedAmount,
        expense_date: (expense_date || "").trim()
      };

      const expenseResult = await client
        .from("expenses")
        .insert(expenseRow)
        .select()
        .single();

      if (expenseResult.error) return mutationError(expenseResult.error, "INSERT expenses");

      const expense = expenseResult.data;
      const ids = Array.isArray(split_roommate_ids) ? split_roommate_ids : [];
      const share = ids.length && parsedAmount !== null && !Number.isNaN(parsedAmount)
        ? Math.round((parsedAmount / ids.length) * 100) / 100
        : 0;
      const splitRows = ids.map((roommateId) => ({
        expense_id: expense.id,
        roommate_id: Number(roommateId),
        share_amount: share,
        is_settled: String(roommateId) === String(parsedPayer)
      }));

      let createdSplits = [];
      if (splitRows.length) {
        const splitResult = await client
          .from("expense_splits")
          .insert(splitRows)
          .select();

        if (splitResult.error) {
          await client.from("expenses").delete().eq("id", expense.id);
          return mutationError(splitResult.error, "INSERT expenses + expense_splits");
        }
        createdSplits = splitResult.data || [];
      }

      recordLog(
        true,
        "INSERT expenses + expense_splits",
        `Added expense #${expense.id} with ${createdSplits.length} split row(s).`
      );
      return { ok: true, data: { expense, splits: createdSplits } };
    },

    async deleteExpense(id) {
      if (!client) return mutationError({ message: "Supabase is not configured." }, "DELETE expenses");

      const { error } = await client.from("expenses").delete().eq("id", id);
      if (error) return mutationError(error, "DELETE expenses");
      recordLog(true, "DELETE expenses", `Deleted expense #${id}.`);
      return { ok: true };
    },

    async toggleSplitSettled(splitId, nextSettled) {
      if (!client) return mutationError({ message: "Supabase is not configured." }, "UPDATE expense_splits");

      const { data, error } = await client
        .from("expense_splits")
        .update({ is_settled: Boolean(nextSettled) })
        .eq("id", splitId)
        .select()
        .single();

      if (error) return mutationError(error, "UPDATE expense_splits");
      recordLog(true, "UPDATE expense_splits", `Set split #${data.id} is_settled=${data.is_settled}.`);
      return { ok: true, data };
    },

    async getInspectorSnapshot() {
      const all = await window.AppDB.getAll();
      const tables = all.ok
        ? all.data
        : { roommates: [], expenses: [], expense_splits: [] };

      return {
        mode,
        statusMessage,
        lastLog,
        syncedAt: new Date().toLocaleTimeString(),
        tables: [
          {
            name: "roommates",
            columns: [
              { key: "id", badge: "PK" },
              { key: "name" },
              { key: "email" },
              { key: "room_label" }
            ],
            rows: tables.roommates
          },
          {
            name: "expenses",
            columns: [
              { key: "id", badge: "PK" },
              { key: "paid_by", badge: "FK" },
              { key: "description" },
              { key: "category" },
              { key: "amount" },
              { key: "expense_date" }
            ],
            rows: tables.expenses
          },
          {
            name: "expense_splits",
            columns: [
              { key: "id", badge: "PK" },
              { key: "expense_id", badge: "FK" },
              { key: "roommate_id", badge: "FK" },
              { key: "share_amount" },
              { key: "is_settled" }
            ],
            rows: tables.expense_splits
          }
        ]
      };
    }
  };
})();
