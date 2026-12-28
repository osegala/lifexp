import { ApiError } from "./http.mjs";
import { isTaskSize } from "./task-rewards.mjs";

const EDITABLE_FIELDS = new Set(["title", "description", "repeatType", "repeatDays", "active", "taskSize", "startDate", "endDate", "dueTime", "dailyTimes"]);
export const PROTECTED_TASK_FIELDS = new Set([
    "completed", "completedAt", "currentStreak", "bestStreak", "lastCompletedDate",
    "lastCompletedAt", "xpReward", "coinReward", "timeZone", "archived", "archivedAt"
]);
const REPEAT_TYPES = new Set(["NONE", "DAILY", "WEEKLY", "MONTHLY"]);
const WEEKDAYS = new Set(["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]);

function invalid(code, message, field, fieldCode = "INVALID") {
    throw new ApiError(400, code, message, field ? [{ field, code: fieldCode, message }] : undefined);
}

function validateObject(body, creating = false) {
    if (!body || Array.isArray(body) || typeof body !== "object") {
        invalid("VALIDATION_ERROR", "Request body must be a JSON object.");
    }
    const fields = Object.keys(body);
    const protectedFields = fields.filter((field) => PROTECTED_TASK_FIELDS.has(field));
    if (protectedFields.length) {
        throw new ApiError(400, "VALIDATION_ERROR", "Server-managed task fields cannot be changed.",
            protectedFields.map((field) => ({
                field,
                code: "SERVER_MANAGED",
                message: `${field} is managed by the server.`
            })));
    }
    const unsupported = fields.filter((field) => !EDITABLE_FIELDS.has(field) && !(creating && field === "clientRequestId"));
    if (unsupported.length) {
        throw new ApiError(400, "VALIDATION_ERROR", "Request contains unsupported task fields.",
            unsupported.map((field) => ({ field, code: "UNSUPPORTED_FIELD", message: `${field} is not supported.` })));
    }
    return fields;
}

function normalizeTitle(value, required) {
    if (value === undefined && !required) return undefined;
    if (typeof value !== "string" || !value.trim()) {
        invalid("VALIDATION_ERROR", required ? "title is required." : "title must not be blank.", "title", required ? "REQUIRED" : "INVALID_FORMAT");
    }
    const title = value.trim();
    if (title.length > 200) invalid("VALIDATION_ERROR", "title must be at most 200 characters.", "title", "TOO_LONG");
    return title;
}

function normalizeDescription(value) {
    if (value === undefined) return undefined;
    if (value !== null && (typeof value !== "string" || value.length > 2000)) {
        invalid("VALIDATION_ERROR", "description must be null or a string of at most 2000 characters.", "description");
    }
    return value === null || !value.trim() ? null : value.trim();
}

function normalizeRepeatType(value) {
    const repeatType = typeof value === "string" ? value.toUpperCase() : "";
    if (!REPEAT_TYPES.has(repeatType)) {
        invalid("INVALID_REPEAT_TYPE", "repeatType must be NONE, DAILY, WEEKLY, or MONTHLY.", "repeatType");
    }
    return repeatType;
}

function normalizeRepeatDays(value) {
    if (!Array.isArray(value)) invalid("INVALID_REPEAT_DAYS", "repeatDays must be an array.", "repeatDays");
    const days = value.map((day) => typeof day === "string" ? day.toUpperCase() : "");
    if (days.some((day) => !WEEKDAYS.has(day))) {
        invalid("INVALID_REPEAT_DAYS", "repeatDays contains an invalid weekday.", "repeatDays");
    }
    if (new Set(days).size !== days.length) {
        invalid("INVALID_REPEAT_DAYS", "repeatDays must not contain duplicate weekdays.", "repeatDays", "DUPLICATE");
    }
    return days;
}

function normalizeTaskSize(value) {
    const taskSize = typeof value === "string" ? value.toUpperCase() : "";
    if (!isTaskSize(taskSize)) {
        invalid(
            "INVALID_TASK_SIZE",
            "taskSize must be QUICK, SMALL, NORMAL, CHALLENGING, or BIG.",
            "taskSize"
        );
    }
    return taskSize;
}

function dateValue(value, field = "startDate") {
    if (value == null) return null;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)
        || value < "1900-01-01" || value > "9998-12-31"
        || !Number.isFinite(Date.parse(`${value}T00:00:00Z`))
        || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
        invalid(field === "endDate" ? "INVALID_END_DATE" : "INVALID_START_DATE", "Use a valid calendar date in YYYY-MM-DD format.", field);
    }
    return value;
}

function timeValue(value) {
    if (value == null) return null;
    if (typeof value !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
        invalid("INVALID_DUE_TIME", "Use a 24-hour time in HH:mm format.", "dueTime");
    }
    return value;
}

function dailyTimesValue(value, repeatType) {
    if (value === null) return null;
    if (repeatType === "NONE" || !Array.isArray(value) || value.length < 2 || value.length > 8
        || new Set(value).size !== value.length
        || value.some(time => typeof time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) {
        invalid("INVALID_DAILY_TIMES", "Choose 2 to 8 distinct times for a repeating task.", "dailyTimes");
    }
    return [...value].sort();
}

function validateSchedule(repeatType, repeatDays, startDate, endDate, defaultStart) {
    if (repeatType === "MONTHLY" && !startDate) {
        invalid("INVALID_START_DATE", "Monthly tasks need a start date.", "startDate", "REQUIRED");
    }
    const first = startDate ?? defaultStart;
    if (endDate && (repeatType === "NONE" || !first || endDate < first)) {
        invalid("INVALID_END_DATE", "Only repeating tasks can end, on or after their start date.", "endDate");
    }
    if (repeatType === "WEEKLY" && repeatDays.length === 0) {
        invalid("INVALID_REPEAT_DAYS", "repeatDays is required for WEEKLY tasks.", "repeatDays", "REQUIRED");
    }
    if (repeatType !== "WEEKLY" && repeatDays.length > 0) {
        invalid("INVALID_REPEAT_DAYS", "repeatDays is only valid for WEEKLY tasks.", "repeatDays");
    }
}

export function validateTaskCreate(body, { today } = {}) {
    validateObject(body, true);
    if (body.clientRequestId !== undefined && (typeof body.clientRequestId !== "string"
        || !/^[a-zA-Z0-9_-]{16,80}$/.test(body.clientRequestId))) {
        invalid("VALIDATION_ERROR", "clientRequestId must be 16–80 letters, numbers, hyphens or underscores.", "clientRequestId");
    }
    const repeatType = normalizeRepeatType(body.repeatType ?? "NONE");
    const repeatDays = normalizeRepeatDays(body.repeatDays ?? []);
    const startDate = dateValue(body.startDate);
    const endDate = dateValue(body.endDate, "endDate");
    const dueTime = timeValue(body.dueTime);
    validateSchedule(repeatType, repeatDays, startDate, endDate, today);
    if (body.active !== undefined && typeof body.active !== "boolean") {
        invalid("VALIDATION_ERROR", "active must be a boolean.", "active");
    }
    return {
        title: normalizeTitle(body.title, true),
        ...(body.clientRequestId === undefined ? {} : { clientRequestId: body.clientRequestId }),
        description: normalizeDescription(body.description) ?? null,
        taskSize: normalizeTaskSize(body.taskSize ?? "NORMAL"),
        repeatType,
        repeatDays,
        ...(body.startDate === undefined ? {} : { startDate }),
        ...(body.endDate === undefined ? {} : { endDate }),
        ...(body.dueTime === undefined ? {} : { dueTime }),
        ...(Object.hasOwn(body, "dailyTimes") ? { dailyTimes: dailyTimesValue(body.dailyTimes, repeatType) } : {}),
        active: body.active ?? true
    };
}

export function validateTaskPatch(body, existing) {
    const fields = validateObject(body);
    if (!fields.length) invalid("VALIDATION_ERROR", "At least one editable field is required.");

    const patch = {};
    if (Object.hasOwn(body, "title")) patch.title = normalizeTitle(body.title, false);
    if (Object.hasOwn(body, "description")) patch.description = normalizeDescription(body.description);
    if (Object.hasOwn(body, "taskSize")) patch.taskSize = normalizeTaskSize(body.taskSize);
    if (Object.hasOwn(body, "active")) {
        if (typeof body.active !== "boolean") invalid("VALIDATION_ERROR", "active must be a boolean.", "active");
        patch.active = body.active;
    }
    if (Object.hasOwn(body, "repeatType")) patch.repeatType = normalizeRepeatType(body.repeatType);
    if (Object.hasOwn(body, "repeatDays")) patch.repeatDays = normalizeRepeatDays(body.repeatDays);
    if (Object.hasOwn(body, "startDate")) patch.startDate = dateValue(body.startDate);
    if (Object.hasOwn(body, "endDate")) patch.endDate = dateValue(body.endDate, "endDate");
    if (Object.hasOwn(body, "dueTime")) patch.dueTime = timeValue(body.dueTime);

    const repeatType = patch.repeatType ?? existing.repeatType ?? "NONE";
    if (existing.hasDailyTimes && !Object.hasOwn(body, "dailyTimes")) {
        invalid("DAILY_TIMES_REQUIRED", "Update the app to edit this task.", "dailyTimes");
    }
    if (Object.hasOwn(body, "dailyTimes")) patch.dailyTimes = dailyTimesValue(body.dailyTimes, repeatType);
    const repeatDays = Object.hasOwn(patch, "repeatDays")
        ? patch.repeatDays
        : Object.hasOwn(patch, "repeatType") && repeatType !== "WEEKLY"
            ? []
            : existing.repeatDays ?? [];
    // An older client switching to a one-off cannot leave a hidden recurrence bound.
    if (patch.repeatType === "NONE" && existing.endDate && !Object.hasOwn(patch, "endDate")) patch.endDate = null;
    const start = Object.hasOwn(patch, "startDate") ? patch.startDate : existing.startDate;
    const end = Object.hasOwn(patch, "endDate") ? patch.endDate : existing.endDate;
    validateSchedule(repeatType, repeatDays, start, end, existing.defaultStartDate);
    if (Object.hasOwn(patch, "repeatType") && repeatType !== "WEEKLY") patch.repeatDays = [];
    return patch;
}
