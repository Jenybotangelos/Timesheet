import { Router } from "express";
import { getPool } from "../db";

const router = Router();

// IST offset helpers
function getUtcDate(istDate: string, utcTime: string): string {
  const [h, m] = utcTime.split(":").map(Number);
  if (h * 60 + m >= 1110) { // 18:30
    const d = new Date(istDate + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().split("T")[0];
  }
  return istDate;
}

function prevDay(date: string): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().split("T")[0];
}

function istToUtcTime(istTime: string): string {
  const [h, m] = istTime.split(":").map(Number);
  let totalMin = h * 60 + m - 330;
  if (totalMin < 0) totalMin += 1440;
  return `${String(Math.floor(totalMin / 60)).padStart(2, "0")}:${String(totalMin % 60).padStart(2, "0")}`;
}

function utcToIst(utcTime: string): string {
  const [h, m] = utcTime.split(":").map(Number);
  let totalMin = h * 60 + m + 330;
  if (totalMin >= 1440) totalMin -= 1440;
  return `${String(Math.floor(totalMin / 60)).padStart(2, "0")}:${String(totalMin % 60).padStart(2, "0")}`;
}

function utcDateTimeToIst(utcDate: string, utcTime: string): { date: string; time: string } {
  const [h, m] = utcTime.split(":").map(Number);
  let totalMin = h * 60 + m + 330;
  let date = utcDate;
  if (totalMin >= 1440) {
    totalMin -= 1440;
    const d = new Date(utcDate + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + 1);
    date = d.toISOString().split("T")[0];
  }
  const time = `${String(Math.floor(totalMin / 60)).padStart(2, "0")}:${String(totalMin % 60).padStart(2, "0")}`;
  return { date, time };
}

// Helper: convert a block to individual 1-hour rows (no rounding)
function blockToHours(fromUtc: string, toUtc: string): { from: string; to: string }[] {
  // Extract HH:mm from possible ISO string
  const fromStr = fromUtc.includes("T") ? fromUtc.split("T")[1].substring(0, 5) : fromUtc.substring(0, 5);
  const toStr = toUtc.includes("T") ? toUtc.split("T")[1].substring(0, 5) : toUtc.substring(0, 5);

  const [fh, fm] = fromStr.split(":").map(Number);
  const [th, tm] = toStr.split(":").map(Number);
  const startMin = fh * 60 + fm;
  const endMin = th * 60 + tm;

  const hours: { from: string; to: string }[] = [];
  for (let m = startMin; m < endMin; m += 60) {
    const nextM = Math.min(m + 60, endMin);
    hours.push({
      from: `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`,
      to: `${String(Math.floor(nextM / 60)).padStart(2, "0")}:${String(nextM % 60).padStart(2, "0")}`,
    });
  }
  return hours;
}

// GET /api/tasks?email=xxx&date=2026-06-04
// Returns hourly rows with task descriptions + submitted flag
router.get("/", async (req, res) => {
  try {
    const { email, date } = req.query;
    if (!email || !date) {
      return res.status(400).json({ error: "email and date are required" });
    }

    const pool = await getPool();

    // Check task status for this IST date (only entries whose override times belong to this IST day)
    const pDate = prevDay(date as string);
    const taskCheck = await pool.request()
      .input("email", email as string)
      .input("date", date as string)
      .input("prevDate", pDate)
      .query(
        `SELECT TOP 1 t.status 
         FROM timesheet_task_entries t
         JOIN timesheet_date_overrides o ON o.id = t.override_id
         WHERE t.employee_email = @email AND (
           (o.override_date = @date AND o.from_time_utc < '18:30:00') OR
           (o.override_date = @prevDate AND o.from_time_utc >= '18:30:00')
         )`
      );

    const status: "draft" | "submitted" | null = taskCheck.recordset.length > 0
      ? taskCheck.recordset[0].status
      : null;
    const submitted = status === "submitted";

    // Check overrides first (already stored as hourly rows)
    const overrides = await pool.request()
      .input("email", email as string)
      .input("date", date as string)
      .input("prevDate", pDate)
      .query(
        `SELECT o.id, o.from_time_utc, o.to_time_utc, t.task_description, t.project_id, t.project_task_id, t.bucket_id
         FROM timesheet_date_overrides o
         LEFT JOIN timesheet_task_entries t ON t.override_id = o.id
         WHERE o.employee_email = @email AND (
           (o.override_date = @date AND o.from_time_utc < '18:30:00') OR
           (o.override_date = @prevDate AND o.from_time_utc >= '18:30:00')
         )
         ORDER BY CASE WHEN o.from_time_utc >= '18:30:00' THEN 0 ELSE 1 END, o.from_time_utc`
      );

    if (overrides.recordset.length > 0) {
      // Override rows are already hourly — return them with IST times
      const hours = overrides.recordset.map((r: any) => {
        const fromRaw = r.from_time_utc instanceof Date
          ? r.from_time_utc.toISOString()
          : String(r.from_time_utc);
        const toRaw = r.to_time_utc instanceof Date
          ? r.to_time_utc.toISOString()
          : String(r.to_time_utc);
        const fromUtc = fromRaw.includes("T") ? fromRaw.split("T")[1].substring(0, 5) : fromRaw.substring(0, 5);
        const toUtc = toRaw.includes("T") ? toRaw.split("T")[1].substring(0, 5) : toRaw.substring(0, 5);
        return {
          from_time_ist: utcToIst(fromUtc),
          to_time_ist: utcToIst(toUtc),
          task_description: r.task_description || "",
          project_id: r.project_id || null,
          project_task_id: r.project_task_id || null,
          bucket_id: r.bucket_id || null,
        };
      });
      return res.json({ source: "override", submitted, status, hours });
    }

    // Fall back to default blocks — convert to hourly
    const defaults = await pool.request()
      .input("email", email as string)
      .query(
        `SELECT from_time_utc, to_time_utc
         FROM timesheet_default_blocks
         WHERE employee_email = @email
         ORDER BY from_time_utc`
      );

    const hours: { from_time_ist: string; to_time_ist: string; task_description: string }[] = [];
    for (const block of defaults.recordset) {
      // Handle Date objects or strings from mssql
      const fromRaw = block.from_time_utc instanceof Date
        ? block.from_time_utc.toISOString()
        : String(block.from_time_utc);
      const toRaw = block.to_time_utc instanceof Date
        ? block.to_time_utc.toISOString()
        : String(block.to_time_utc);

      const hourSlots = blockToHours(fromRaw, toRaw);
      for (const slot of hourSlots) {
        hours.push({ from_time_ist: utcToIst(slot.from), to_time_ist: utcToIst(slot.to), task_description: "" });
      }
    }

    res.json({ source: "default", submitted, status, hours });
  } catch (err) {
    console.error("Error fetching tasks:", err);
    res.status(500).json({ error: "Failed to fetch tasks" });
  }
});

// POST /api/tasks — Save draft or final submit
// Body: { email, date, hours: [{ from, to, taskDescription }], action: "save" | "submit" }
router.post("/", async (req, res) => {
  try {
    const { email, date, hours, action = "submit" } = req.body;

    if (!email || !date || !Array.isArray(hours)) {
      return res.status(400).json({ error: "email, date, and hours array are required" });
    }

    const pool = await getPool();

    // Check if already submitted (final) for this IST date
    const pDateCheck = prevDay(date);
    const existing = await pool.request()
      .input("email", email)
      .input("date", date)
      .input("prevDate", pDateCheck)
      .query(
        `SELECT TOP 1 t.status 
         FROM timesheet_task_entries t
         JOIN timesheet_date_overrides o ON o.id = t.override_id
         WHERE t.employee_email = @email AND (
           (o.override_date = @date AND o.from_time_utc < '18:30:00') OR
           (o.override_date = @prevDate AND o.from_time_utc >= '18:30:00')
         )`
      );

    if (existing.recordset.length > 0 && existing.recordset[0].status === "submitted") {
      return res.status(409).json({ error: "Tasks already submitted for this date. Cannot edit." });
    }

    // For final submit, all tasks must be filled
    if (action === "submit") {
      const emptyTask = hours.find((h: any) => !h.taskDescription || !h.taskDescription.trim());
      if (emptyTask) {
        return res.status(400).json({ error: "All task descriptions must be filled before submitting." });
      }
    }

    const status = action === "submit" ? "submitted" : "draft";

    const transaction = pool.transaction();
    await transaction.begin();

    try {
      // Get existing overrides with their task entry status (both possible dates)
      const pDate = prevDay(date);
      const existingOverrides = await transaction.request()
        .input("email", email)
        .input("date", date)
        .input("prevDate", pDate)
        .query(
          `SELECT o.id, o.from_time_utc, o.to_time_utc, t.id as task_id, t.status as task_status
           FROM timesheet_date_overrides o
           LEFT JOIN timesheet_task_entries t ON t.override_id = o.id
           WHERE o.employee_email = @email AND (
             (o.override_date = @date AND o.from_time_utc < '18:30:00') OR
             (o.override_date = @prevDate AND o.from_time_utc >= '18:30:00')
           )
           ORDER BY CASE WHEN o.from_time_utc >= '18:30:00' THEN 0 ELSE 1 END, o.from_time_utc`
        );

      // Build a map of existing overrides by time slot
      const overrideMap = new Map<string, { id: number; hasTask: boolean; taskId: number | null; taskStatus: string | null }>();
      for (const r of existingOverrides.recordset) {
        const fromRaw = r.from_time_utc instanceof Date ? r.from_time_utc.toISOString() : String(r.from_time_utc);
        const toRaw = r.to_time_utc instanceof Date ? r.to_time_utc.toISOString() : String(r.to_time_utc);
        const fromStr = fromRaw.includes("T") ? fromRaw.split("T")[1].substring(0, 5) : fromRaw.substring(0, 5);
        const toStr = toRaw.includes("T") ? toRaw.split("T")[1].substring(0, 5) : toRaw.substring(0, 5);
        overrideMap.set(`${fromStr}-${toStr}`, { id: r.id, hasTask: r.task_id !== null, taskId: r.task_id, taskStatus: r.task_status });
      }

      let savedCount = 0;

      for (const hour of hours) {
        // Convert IST from/to to UTC for lookup and storage
        const fromUtc = istToUtcTime(hour.from);
        const toUtc = istToUtcTime(hour.to);
        const key = `${fromUtc}-${toUtc}`;
        const existing = overrideMap.get(key);

        if (existing && existing.hasTask) {
          if (existing.taskStatus === "submitted") {
            // Submitted task — locked, cannot change
            if (action === "submit") {
              await transaction.request()
                .input("taskId", existing.taskId)
                .input("status", "submitted")
                .query("UPDATE timesheet_task_entries SET status = @status WHERE id = @taskId");
            }
            savedCount++;
            continue;
          }
          // Draft task — update description, project, and status
          await transaction.request()
            .input("taskId", existing.taskId)
            .input("taskDescription", hour.taskDescription || "")
            .input("status", status)
            .input("projectId", hour.projectId || null)
            .input("projectTaskId", hour.projectTaskId || null)
            .input("bucketId", hour.bucketId || null)
            .query("UPDATE timesheet_task_entries SET task_description = @taskDescription, status = @status, project_id = @projectId, project_task_id = @projectTaskId, bucket_id = @bucketId WHERE id = @taskId");
          savedCount++;
          continue;
        }

        // Only insert task entry if description is filled
        if (!hour.taskDescription || !hour.taskDescription.trim()) {
          // For submit this shouldn't happen (validated above), for save just skip
          continue;
        }

        let overrideId: number;
        if (existing) {
          // Override exists but no task — use its ID
          overrideId = existing.id;
        } else {
          // No override yet — insert one with correct UTC date
          const utcDate = getUtcDate(date, fromUtc);
          const insertResult = await transaction.request()
            .input("email", email)
            .input("utcDate", utcDate)
            .input("from", fromUtc)
            .input("to", toUtc)
            .query("INSERT INTO timesheet_date_overrides (employee_email, override_date, from_time_utc, to_time_utc) OUTPUT INSERTED.id VALUES (@email, @utcDate, @from, @to)");
          overrideId = insertResult.recordset[0].id;
        }

        // Insert task entry with correct UTC date
        const taskUtcDate = getUtcDate(date, fromUtc);
        await transaction.request()
          .input("email", email)
          .input("utcDate", taskUtcDate)
          .input("taskDescription", hour.taskDescription)
          .input("overrideId", overrideId)
          .input("status", status)
          .input("projectId", hour.projectId || null)
          .input("projectTaskId", hour.projectTaskId || null)
          .input("bucketId", hour.bucketId || null)
          .query("INSERT INTO timesheet_task_entries (employee_email, task_date, task_description, submitted_at_utc, override_id, status, project_id, project_task_id, bucket_id) VALUES (@email, @utcDate, @taskDescription, GETUTCDATE(), @overrideId, @status, @projectId, @projectTaskId, @bucketId)");
        savedCount++;
      }

      // Collect unique bucket IDs that were touched
      const touchedBuckets = new Set<number>();
      for (const hour of hours) {
        if (hour.bucketId) touchedBuckets.add(hour.bucketId);
      }

      // Update consumption_hr for each touched bucket
      for (const bucketId of touchedBuckets) {
        await transaction.request()
          .input("bucketId", bucketId)
          .query(
            `UPDATE timesheet_task_buckets
             SET consumption_hr = ISNULL((
               SELECT SUM(DATEDIFF(MINUTE, o.from_time_utc, o.to_time_utc)) / 60.0
               FROM timesheet_task_entries te
               JOIN timesheet_date_overrides o ON o.id = te.override_id
               WHERE te.bucket_id = @bucketId
             ), 0)
             WHERE id = @bucketId`
          );
      }

      await transaction.commit();
      const msg = action === "submit" ? "Tasks submitted" : `Draft saved (${savedCount} tasks)`;
      res.status(201).json({ message: msg, count: savedCount, status });
    } catch (err) {
      await transaction.rollback();
      throw err;
    }
  } catch (err) {
    console.error("Error saving tasks:", err);
    res.status(500).json({ error: "Failed to save tasks" });
  }
});

// ---- Paginated reports (admin only) ----
// Both reports share one query. Filtering, totals and paging happen in SQL so the
// page only receives one page of rows plus the totals for everything matching.

// IST date of an entry: override date + UTC start time + 5:30
const IST_DATE_SQL = `CAST(DATEADD(minute, DATEPART(hour, o.from_time_utc) * 60 + DATEPART(minute, o.from_time_utc) + 330, CAST(o.override_date AS datetime2)) AS date)`;
// Length of an entry in minutes (an entry may cross midnight)
const MINUTES_SQL = `(DATEDIFF(minute, o.from_time_utc, o.to_time_utc) + 1440) % 1440`;

const REPORT_FROM = `
  FROM timesheet_task_entries t
  JOIN timesheet_employees e ON e.email = t.employee_email
  LEFT JOIN timesheet_projects p ON p.id = t.project_id
  LEFT JOIN timesheet_project_tasks pt ON pt.id = t.project_task_id
  LEFT JOIN timesheet_task_buckets b ON b.id = t.bucket_id
  LEFT JOIN timesheet_date_overrides o ON o.id = t.override_id`;

const ORDER_BY = {
  project: "p.name, e.name, t.task_date, o.from_time_utc, t.id",
  date: "e.name, t.task_date, o.from_time_utc, t.id",
};

async function isAdmin(pool: any, email: string): Promise<boolean> {
  const r = await pool.request()
    .input("email", email)
    .query("SELECT role FROM timesheet_employees WHERE email = @email");
  return r.recordset.length > 0 && r.recordset[0].role === "admin";
}

function toIstRow(r: any) {
  const fromRaw = r.from_time_utc instanceof Date ? r.from_time_utc.toISOString() : String(r.from_time_utc || "");
  const toRaw = r.to_time_utc instanceof Date ? r.to_time_utc.toISOString() : String(r.to_time_utc || "");
  const fromUtc = fromRaw.includes("T") ? fromRaw.split("T")[1].substring(0, 5) : fromRaw.substring(0, 5);
  const toUtc = toRaw.includes("T") ? toRaw.split("T")[1].substring(0, 5) : toRaw.substring(0, 5);

  const overrideDateRaw = r.override_date instanceof Date
    ? r.override_date.toISOString().split("T")[0]
    : String(r.override_date || "").split("T")[0];

  // Convert UTC date+time together to IST date+time
  let istDate = overrideDateRaw;
  let fromIst: string | null = null;
  let toIst: string | null = null;
  if (fromUtc && overrideDateRaw) {
    const fromResult = utcDateTimeToIst(overrideDateRaw, fromUtc);
    istDate = fromResult.date;
    fromIst = fromResult.time;
  }
  if (toUtc && overrideDateRaw) {
    toIst = utcDateTimeToIst(overrideDateRaw, toUtc).time;
  }

  return {
    employee_email: r.employee_email,
    employee_name: r.employee_name,
    task_date: istDate,
    task_description: r.task_description,
    status: r.status,
    project_id: r.project_id,
    project_name: r.project_name,
    project_task_id: r.project_task_id,
    project_task_name: r.project_task_name,
    bucket_id: r.bucket_id,
    bucket_name: r.bucket_name,
    from_time_ist: fromIst,
    to_time_ist: toIst,
  };
}

async function runReport(req: any, res: any, kind: "project" | "date") {
  const q = req.query;
  const email = q.email as string;
  if (!email) {
    return res.status(400).json({ error: "email is required" });
  }
  if (kind === "date" && (!q.startDate || !q.endDate)) {
    return res.status(400).json({ error: "startDate, endDate, and email are required" });
  }

  // The date-wise report always has a range; the project report may optionally be narrowed to one
  const hasRange = !!(q.startDate && q.endDate);

  const pool = await getPool();
  if (!(await isAdmin(pool, email))) {
    return res.status(403).json({ error: "Only admins can view reports" });
  }

  const page = Math.max(1, parseInt(q.page as string) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(q.pageSize as string) || 50));
  const toId = (v: any) => (v && !isNaN(parseInt(v)) ? parseInt(v) : null);
  const filters = {
    employee: (q.employee as string) || null,
    projectId: toId(q.projectId),
    taskId: toId(q.taskId),
    stage: (q.stage as string) || null,
  };

  // Base scope: which entries the report covers at all
  const base: string[] = [];
  if (kind === "project") base.push("t.project_id IS NOT NULL");
  if (hasRange) {
    // task_date prefilter (one day wider, as UTC dates can map to the next IST day) keeps it index-friendly
    base.push("t.task_date >= @prevStart AND t.task_date <= @endDate");
    base.push(`${IST_DATE_SQL} BETWEEN @startDate AND @endDate`);
  }
  // Column filters chosen in the table headers
  const projectScope = [...base, ...(filters.projectId ? ["t.project_id = @projectId"] : [])];
  const filtered = [
    ...projectScope,
    ...(filters.employee ? ["t.employee_email = @employee"] : []),
    ...(filters.taskId ? ["t.project_task_id = @taskId"] : []),
    ...(filters.stage ? ["b.bucket_name = @stage"] : []),
  ];
  const where = (conds: string[]) => (conds.length ? `WHERE ${conds.join(" AND ")}` : "");

  const request = () => {
    const r = pool.request();
    if (hasRange) {
      r.input("startDate", q.startDate as string);
      r.input("endDate", q.endDate as string);
      r.input("prevStart", prevDay(q.startDate as string));
    }
    if (filters.projectId) r.input("projectId", filters.projectId);
    if (filters.employee) r.input("employee", filters.employee);
    if (filters.taskId) r.input("taskId", filters.taskId);
    if (filters.stage) r.input("stage", filters.stage);
    return r;
  };

  // Pick the page using only short columns, then fetch those rows in full.
  // Sorting together with the NVARCHAR(MAX) description is what made the old query time out.
  const pageQuery = request()
    .input("offset", (page - 1) * pageSize)
    .input("pageSize", pageSize)
    .query(`
      WITH page_ids AS (
        SELECT t.id, ROW_NUMBER() OVER (ORDER BY ${ORDER_BY[kind]}) AS rn
        ${REPORT_FROM}
        ${where(filtered)}
        ORDER BY ${ORDER_BY[kind]}
        OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY
      )
      SELECT
        t.employee_email, e.name AS employee_name,
        t.task_date, t.task_description, t.status, t.project_id,
        p.name AS project_name,
        t.project_task_id, pt.task_name AS project_task_name,
        t.bucket_id, b.bucket_name,
        o.from_time_utc, o.to_time_utc, o.override_date
      FROM page_ids pi
      JOIN timesheet_task_entries t ON t.id = pi.id
      JOIN timesheet_employees e ON e.email = t.employee_email
      LEFT JOIN timesheet_projects p ON p.id = t.project_id
      LEFT JOIN timesheet_project_tasks pt ON pt.id = t.project_task_id
      LEFT JOIN timesheet_task_buckets b ON b.id = t.bucket_id
      LEFT JOIN timesheet_date_overrides o ON o.id = t.override_id
      ORDER BY pi.rn`);

  // Row count and hours for everything matching the filters, per project
  const totalsQuery = request().query(`
    SELECT p.name AS project_name, COUNT(*) AS row_count, SUM(${MINUTES_SQL}) AS minutes
    ${REPORT_FROM}
    ${where(filtered)}
    GROUP BY p.name`);

  // Dropdown choices: projects across the report scope; tasks and stages narrow to the chosen project
  const optionsQuery = request().query(`
    SELECT DISTINCT 'project' AS kind, CAST(t.project_id AS NVARCHAR(20)) AS value, p.name AS label
    ${REPORT_FROM} ${where([...base, "t.project_id IS NOT NULL"])}
    UNION
    SELECT DISTINCT 'task', CAST(t.project_task_id AS NVARCHAR(20)), pt.task_name
    ${REPORT_FROM} ${where([...projectScope, "t.project_task_id IS NOT NULL", "pt.task_name IS NOT NULL"])}
    UNION
    SELECT DISTINCT 'stage', b.bucket_name, b.bucket_name
    ${REPORT_FROM} ${where([...projectScope, "b.bucket_name IS NOT NULL"])}`);

  const [pageResult, totalsResult, optionsResult] = await Promise.all([pageQuery, totalsQuery, optionsQuery]);

  const byLabel = (a: { label: string }, b: { label: string }) =>
    a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
  const opts = (k: string) => optionsResult.recordset.filter((o: any) => o.kind === k && o.label);

  const projectTotals = totalsResult.recordset
    .map((r: any) => ({ project_name: r.project_name || "Unassigned", minutes: r.minutes || 0 }))
    .sort((a: any, b: any) => a.project_name.localeCompare(b.project_name, undefined, { sensitivity: "base" }));

  res.json({
    rows: pageResult.recordset.map(toIstRow),
    page,
    pageSize,
    totalRows: totalsResult.recordset.reduce((sum: number, r: any) => sum + r.row_count, 0),
    totalMinutes: projectTotals.reduce((sum: number, p: any) => sum + p.minutes, 0),
    projectTotals,
    options: {
      projects: opts("project").map((o: any) => ({ value: parseInt(o.value), label: o.label })).sort(byLabel),
      tasks: opts("task").map((o: any) => ({ value: parseInt(o.value), label: o.label })).sort(byLabel),
      stages: opts("stage").map((o: any) => ({ value: o.value, label: o.label })).sort(byLabel),
    },
  });
}

// GET /api/tasks/weekly?startDate=2026-06-15&endDate=2026-06-21&email=admin@...
//   &page=1&pageSize=50&employee=&projectId=&taskId=&stage=
// Date-wise report: entries whose IST date falls in the range
router.get("/weekly", async (req, res) => {
  try {
    await runReport(req, res, "date");
  } catch (err) {
    console.error("Error fetching weekly report:", err);
    res.status(500).json({ error: "Failed to fetch weekly report" });
  }
});

// GET /api/tasks/project-report?email=admin@...&page=1&pageSize=50&employee=&projectId=&taskId=&stage=
//   &startDate=&endDate=   (optional; no dates means all time)
// Project-wise report: all entries with a project, with hours per project
router.get("/project-report", async (req, res) => {
  try {
    await runReport(req, res, "project");
  } catch (err) {
    console.error("Error fetching project report:", err);
    res.status(500).json({ error: "Failed to fetch project report" });
  }
});

// GET /api/tasks/my-assignments?email=xxx
// Returns projects/tasks/buckets assigned to this employee
router.get("/my-assignments", async (req, res) => {
  try {
    const { email } = req.query;
    if (!email) {
      return res.status(400).json({ error: "email is required" });
    }

    const pool = await getPool();

    const result = await pool.request()
      .input("email", email as string)
      .query(
        `SELECT 
           p.id AS project_id, p.name AS project_name,
           pt.id AS task_id, pt.task_name, pt.description AS task_description,
           tb.id AS bucket_id, tb.bucket_name
         FROM timesheet_bucket_assignees ba
         JOIN timesheet_task_buckets tb ON tb.id = ba.bucket_id
         JOIN timesheet_project_tasks pt ON pt.id = tb.task_id
         JOIN timesheet_projects p ON p.id = pt.project_id
         WHERE ba.employee_email = @email AND p.is_active = 1
         ORDER BY p.name, pt.task_name, tb.id`
      );

    // Group by project -> task -> buckets
    const projectMap = new Map<number, { id: number; name: string; tasks: Map<number, { id: number; name: string; description: string; buckets: { id: number; name: string }[] }> }>();

    for (const row of result.recordset) {
      if (!projectMap.has(row.project_id)) {
        projectMap.set(row.project_id, { id: row.project_id, name: row.project_name, tasks: new Map() });
      }
      const project = projectMap.get(row.project_id)!;
      if (!project.tasks.has(row.task_id)) {
        project.tasks.set(row.task_id, { id: row.task_id, name: row.task_name, description: row.task_description || "", buckets: [] });
      }
      const task = project.tasks.get(row.task_id)!;
      task.buckets.push({ id: row.bucket_id, name: row.bucket_name });
    }

    const response = Array.from(projectMap.values()).map((p) => ({
      id: p.id,
      name: p.name,
      tasks: Array.from(p.tasks.values()),
    }));

    res.json(response);
  } catch (err) {
    console.error("Error fetching assignments:", err);
    res.status(500).json({ error: "Failed to fetch assignments" });
  }
});

export default router;
