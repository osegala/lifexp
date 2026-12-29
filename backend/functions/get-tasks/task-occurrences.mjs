import { createHash } from "node:crypto";
import { addDays, localDate, WEEKDAYS } from "./dates.mjs";
import { ApiError } from "./http.mjs";
import { completedOn, isRecurring, scheduledOn } from "./task-schedule.mjs";

export const MAX_CALENDAR_DAYS = 42;
export const MAX_CALENDAR_TASKS = 50;

export function calendarDate(value) {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
        && value >= "1900-01-01" && value <= "9998-12-31"
        && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
        && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

export function calendarRange(query = {}) {
    if (!["from", "to", "limit", "cursor"].some(key => Object.hasOwn(query, key))) return null;
    if (!calendarDate(query.from) || !calendarDate(query.to) || query.to < query.from
        || query.to > addDays(query.from, MAX_CALENDAR_DAYS - 1)) {
        throw new ApiError(400, "INVALID_CALENDAR_RANGE", "from and to must bound at most 42 inclusive calendar dates.");
    }
    const limit = query.limit === undefined ? 25 : Number(query.limit);
    if ((query.limit !== undefined && !/^[1-9]\d?$/.test(query.limit))
        || !Number.isInteger(limit) || limit > MAX_CALENDAR_TASKS) {
        throw new ApiError(400, "INVALID_CALENDAR_LIMIT", "limit must be an integer between 1 and 50.");
    }
    return { from: query.from, to: query.to, limit, cursor: query.cursor };
}

// The token is a read precondition, not authorization. PK always comes from JWT.
export function calendarCursor(range, context, sortKey) {
    const scope = createHash("sha256").update(JSON.stringify(context)).digest("hex");
    if (sortKey) return Buffer.from(JSON.stringify({ scope, sk: sortKey })).toString("base64url");
    if (range.cursor === undefined) return null;
    try {
        if (typeof range.cursor !== "string" || range.cursor.length > 2048 || !/^[\w-]+$/.test(range.cursor)) throw new Error();
        const value = JSON.parse(Buffer.from(range.cursor, "base64url").toString("utf8"));
        if (value.scope !== scope || typeof value.sk !== "string" || !value.sk.startsWith("TASK#")
            || value.sk.length <= 5 || Buffer.byteLength(value.sk, "utf8") > 1024) throw new Error();
        return value.sk;
    } catch {
        throw new ApiError(400, "INVALID_CALENDAR_CURSOR", "Calendar cursor is invalid or its account, range, date or timezone changed.");
    }
}

// Legacy records have no persisted schedule counter. Bind their rule and profile
// timezone without mutating them; future versioned writers require a separate rollout.
export function scheduleRevision(task, timeZone) {
    return `v1:${createHash("sha256").update(JSON.stringify([
        task.taskId, task.repeatType, [...task.repeatDays].sort(), task.startDate ?? null,
        task.endDate ?? null, task.dueTime ?? null, task.active, task.archived,
        task.createdAt ?? null, timeZone, task.scheduleSchemaVersion ?? 1,
        ...(task.dailyTimes ? [task.dailyTimes] : [])
    ])).digest("hex")}`;
}

export const occurrenceId = (task, date) => `${task.taskId}#${isRecurring(task) ? date : "ONCE"}`;

const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function supportedSchedule(task) {
    return ((task.scheduleSchemaVersion ?? 1) === 1 || (task.scheduleSchemaVersion === 3 && task.everHadDailyTimes === true))
        && (task.dailyTimes === undefined || (isRecurring(task) && task.dailyTimes.length >= 2
            && task.dailyTimes.length <= 8 && new Set(task.dailyTimes).size === task.dailyTimes.length
            && task.dailyTimes.every(time => typeof time === "string" && clock.test(time))))
        && ["NONE", "DAILY", "WEEKLY", "MONTHLY"].includes(task.repeatType)
        && (task.startDate == null || calendarDate(task.startDate))
        && (task.endDate == null || (isRecurring(task) && calendarDate(task.endDate)
            && (!task.startDate || task.endDate >= task.startDate)))
        && (task.repeatType !== "MONTHLY" || Boolean(task.startDate))
        && (task.repeatType !== "WEEKLY" || (task.repeatDays.length > 0
            && task.repeatDays.every(day => WEEKDAYS.includes(day))));
}

export function completionPrecondition(body) {
    if (!body || Array.isArray(body) || typeof body !== "object") {
        throw new ApiError(400, "VALIDATION_ERROR", "Completion body must be a JSON object.");
    }
    if (!Object.keys(body).length) return null;
    const timed = Object.hasOwn(body, "occurrenceTime");
    if ((timed && (typeof body.occurrenceTime !== "string" || !clock.test(body.occurrenceTime)))
        || Object.keys(body).length !== (timed ? 3 : 2) || !Object.hasOwn(body, "occurrenceDate")
        || !Object.hasOwn(body, "scheduleRevision")
        || (body.occurrenceDate !== null && !calendarDate(body.occurrenceDate))
        || typeof body.scheduleRevision !== "string" || !/^v1:[a-f0-9]{64}$/.test(body.scheduleRevision)) {
        throw new ApiError(400, "VALIDATION_ERROR", "Provide only occurrenceDate and its scheduleRevision; rewards are server-managed.");
    }
    return body;
}

export function requireOccurrence(task, today, timeZone, expected) {
    // Never let an older empty-body client bypass a future unsupported schema.
    if (!supportedSchedule(task)) throw new ApiError(409, "UNSUPPORTED_TASK_SCHEDULE", "This task's schedule is unavailable.");
    if (task.dailyTimes ? !task.dailyTimes.includes(expected?.occurrenceTime) : expected?.occurrenceTime != null) {
        throw new ApiError(409, "TASK_OCCURRENCE_CHANGED", "Reload the scheduled times before completing this task.");
    }
    if (!expected) return;
    if (expected.scheduleRevision !== scheduleRevision(task, timeZone)) {
        throw new ApiError(409, "TASK_SCHEDULE_CHANGED", "Reload this task's occurrences before completing it.");
    }
    const date = expected.occurrenceDate;
    if (date !== null && date > today) throw new ApiError(400, "FUTURE_OCCURRENCE", "Future occurrences cannot be completed.");
    if (isRecurring(task)) {
        if (date !== today) throw new ApiError(400, "OCCURRENCE_NOT_TODAY", "Only today's recurring occurrence can be completed.");
    } else if (date !== (task.startDate ?? null)) {
        throw new ApiError(409, "TASK_OCCURRENCE_CHANGED", "Reload this one-off task before completing it.");
    }
}

export function projectOccurrences(task, range, today, timeZone, markers = []) {
    const revision = scheduleRevision(task, timeZone);
    const supported = supportedSchedule(task);
    const recurring = isRecurring(task);
    const ledger = new Map(markers.map(item => [item.completionDate?.S ?? item.SK.S.slice(-10), item]));
    const row = (date, scheduled) => {
        const marker = ledger.get(date);
        const last = recurring && task.lastCompletedDate === date;
        const legacyToday = recurring && date === today && completedOn(task, today, timeZone);
        const completed = marker || last || legacyToday || (!recurring && task.completed) ? true
            : recurring && date < today ? null : false;
        const reason = !supported ? "UNSUPPORTED_TASK_SCHEDULE"
            : task.archived ? "TASK_ARCHIVED" : task.active === false ? "TASK_INACTIVE"
                : completed === true ? "TASK_ALREADY_COMPLETED"
                    : date !== null && date > today ? "FUTURE_OCCURRENCE"
                        : recurring && date < today ? "OCCURRENCE_NOT_TODAY"
                            : !scheduled ? "TASK_NOT_DUE" : null;
        const checks = marker?.checkIns?.M ?? {};
        const checkIns = supported && (task.dailyTimes || Object.keys(checks).length)
            ? [...new Set([...(scheduled ? task.dailyTimes ?? [] : []), ...Object.keys(checks)])].sort().map(time => ({
                occurrenceId: occurrenceId(task, date) + "#" + time,
                time, scheduled: scheduled && task.dailyTimes?.includes(time) === true, completedAt: checks[time]?.S ?? null,
                canComplete: date === today && scheduled && task.active && !task.archived
                    && task.dailyTimes?.includes(time) === true && !checks[time] && Object.keys(checks).length < 8
            })) : undefined;
        return {
            ...(checkIns ? { checkIns } : {}),
            occurrenceId: occurrenceId(task, date), taskId: task.taskId, occurrenceDate: date,
            timeZone, scheduleRevision: revision, scheduled, completed,
            completionSource: marker ? "LEDGER" : last ? "LAST_COMPLETED_DATE"
                : legacyToday ? "LEGACY_TODAY" : !recurring ? "ONE_OFF_STATE" : completed === null ? "UNKNOWN" : "NONE",
            completedAt: marker?.completedAt?.S ?? (last ? task.lastCompletedAt ?? null : (legacyToday || !recurring && completed) ? task.completedAt ?? null : null),
            completedLocalDate: marker ? date : last ? date : !recurring ? task.completedLocalDate ?? null : null,
            completedTimeZone: marker?.timeZone?.S ?? (!recurring ? task.completedTimeZone ?? null : null),
            canComplete: reason === null && !task.dailyTimes, reason: reason ?? (task.dailyTimes ? "USE_CHECK_INS" : null)
        };
    };
    if (!supported) return [{ ...row(null, false), completed: null, completionSource: "UNKNOWN" }];
    if (!recurring) {
        const date = task.startDate ?? null;
        return date === null || (date >= range.from && date <= range.to)
            ? [row(date, scheduledOn({ ...task, active: true, archived: false, completed: false }, date ?? today))] : [];
    }
    let createdDate = null;
    if (task.createdAt && Number.isFinite(Date.parse(task.createdAt))) createdDate = localDate(new Date(task.createdAt), timeZone);
    const result = [];
    for (let date = range.from; date <= range.to; date = addDays(date, 1)) {
        // Current rule expansion is not an assertion about previous schedule edits.
        const scheduled = (!createdDate || date >= createdDate)
            && scheduledOn({ ...task, active: true, archived: false }, date);
        if (scheduled || ledger.has(date) || task.lastCompletedDate === date) result.push(row(date, scheduled));
    }
    return result;
}
