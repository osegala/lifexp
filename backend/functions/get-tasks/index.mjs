import {
    DynamoDBClient,
    GetItemCommand,
    QueryCommand
} from "@aws-sdk/client-dynamodb";
import {
    effectiveCurrentStreak,
    isArchived,
    isScheduledOn,
    localDate,
    repeatDays,
    visibleTasks,
    wasCompletedOn,
    weekday
} from "./task-rules.mjs";
import { isRecurring, nextScheduledDate, scheduleFromItem } from "./task-schedule.mjs";
import {
    MAX_CALENDAR_DAYS, MAX_CALENDAR_TASKS, calendarCursor, calendarDate, calendarRange,
    projectOccurrences, scheduleRevision
} from "./task-occurrences.mjs";
import {
    ApiError,
    authSubject,
    badRequest,
    handleApiError,
    internalServerError,
    jsonResponse as response,
    notFound,
    requireActivePlayer,
    unauthorized
} from "./http.mjs";
import { resolveTaskReward } from "./task-rewards.mjs";

const client = new DynamoDBClient({});
const TABLE_NAME = process.env.TABLE_NAME;

function userIdFrom(event) {
    return authSubject(event);
}

async function queryTasks(userPk) {
    const items = [];
    let ExclusiveStartKey;

    do {
        const result = await client.send(new QueryCommand({
            TableName: TABLE_NAME,
            KeyConditionExpression: "PK = :pk AND begins_with(SK, :task)",
            ExpressionAttributeValues: {
                ":pk": { S: userPk },
                ":task": { S: "TASK#" }
            },
            ExclusiveStartKey,
            ConsistentRead: true
        }));

        items.push(...(result.Items ?? []));
        ExclusiveStartKey = result.LastEvaluatedKey;
    } while (ExclusiveStartKey);

    return items;
}

function taskResponse(item, today, timeZone) {
    const archived = isArchived(item);
    const completedToday = wasCompletedOn(item, today, timeZone);
    const scheduled = isScheduledOn(item, today, completedToday);
    const completed = item.completed?.BOOL === true;
    const reward = resolveTaskReward({
        taskSize: item.taskSize?.S,
        xpReward: item.xpReward?.N,
        coinReward: item.coinReward?.N
    });

    return {
        taskId: item.taskId?.S ?? item.SK.S.slice("TASK#".length),
        title: item.title?.S ?? "",
        description: item.description?.S ?? null,
        taskSize: reward.taskSize,
        repeatType: item.repeatType?.S ?? "NONE",
        repeatDays: repeatDays(item),
        startDate: item.startDate?.S ?? null,
        endDate: item.endDate?.S ?? null,
        dueTime: item.dueTime?.S ?? null,
        ...(item.everHadDailyTimes?.BOOL ? { everHadDailyTimes: true } : {}),
        ...(Object.hasOwn(item, "dailyTimes") ? { dailyTimes: scheduleFromItem(item).dailyTimes } : {}),
        nextScheduledDate: nextScheduledDate(scheduleFromItem(item), today, completedToday),
        active: item.active?.BOOL !== false,
        archived,
        archivedAt: item.archivedAt?.S ?? null,
        completed,
        completedAt: item.completedAt?.S ?? null,
        isScheduledToday: scheduled,
        completedToday,
        isDueToday: !Object.hasOwn(item, "dailyTimes") && scheduled && !completedToday,
        currentStreak: effectiveCurrentStreak(item, today),
        bestStreak: Number(item.bestStreak?.N ?? 0),
        xpReward: reward.xp,
        coinReward: reward.coins,
        lastCompletedDate: item.lastCompletedDate?.S ?? null,
        lastCompletedAt: item.lastCompletedAt?.S ?? null,
        createdAt: item.createdAt?.S ?? null,
        updatedAt: item.updatedAt?.S ?? null
    };
}

function listResponse(allTasks, includeArchived, today, timeZone) {
    const summaryTasks = allTasks.filter(task => !task.archived);
    return {
        time: { timeZone, date: today, weekday: weekday(today) },
        summary: {
            total: summaryTasks.length,
            active: summaryTasks.filter(task => task.active).length,
            scheduledToday: summaryTasks.filter(task => task.isScheduledToday).length,
            dueToday: summaryTasks.filter(task => task.isDueToday).length,
            completedToday: summaryTasks.filter(task => task.completedToday).length
        },
        tasks: visibleTasks(allTasks, includeArchived)
    };
}

async function calendarPage(userPk, range, includeArchived, today, timeZone) {
    const context = [userPk, range.from, range.to, range.limit, includeArchived, today, timeZone];
    const cursor = calendarCursor(range, context);
    const result = await client.send(new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :task)",
        ExpressionAttributeValues: { ":pk": { S: userPk }, ":task": { S: "TASK#" } },
        ConsistentRead: true, Limit: range.limit,
        ...(cursor ? { ExclusiveStartKey: { PK: { S: userPk }, SK: { S: cursor } } } : {})
    }));
    const items = (result.Items ?? []).filter(item => includeArchived || !isArchived(item));
    const tasks = items.map(item => ({
        ...taskResponse(item, today, timeZone),
        completedLocalDate: item.completedLocalDate?.S ?? null,
        completedTimeZone: item.completedTimeZone?.S ?? null,
        scheduleSchemaVersion: item.scheduleSchemaVersion ? Number(item.scheduleSchemaVersion.N) : 1
    }));
    const occurrences = [];
    // Bounded fan-out: at most 50 series and five simultaneous ledger queries.
    for (let offset = 0; offset < tasks.length; offset += 5) {
        const groups = await Promise.all(tasks.slice(offset, offset + 5).map(async task => {
            let markers = [];
            if (isRecurring(task)) {
                const prefix = `COMPLETION#${task.taskId}#`;
                const page = await client.send(new QueryCommand({
                    TableName: TABLE_NAME, ConsistentRead: true, Limit: MAX_CALENDAR_DAYS + 1,
                    KeyConditionExpression: "PK = :pk AND SK BETWEEN :from AND :to",
                    ExpressionAttributeValues: { ":pk": { S: userPk },
                        ":from": { S: `${prefix}${range.from}` }, ":to": { S: `${prefix}${range.to}` } }
                }));
                markers = page.Items ?? [];
                if (page.LastEvaluatedKey || markers.length > MAX_CALENDAR_DAYS || markers.some(marker => {
                    const date = marker.SK?.S?.slice(prefix.length);
                    return !calendarDate(date) || date < range.from || date > range.to
                        || marker.SK.S !== `${prefix}${date}`
                        || (marker.taskId?.S && marker.taskId.S !== task.taskId)
                        || (marker.completionDate?.S && marker.completionDate.S !== date);
                })) throw new ApiError(503, "OCCURRENCE_READ_INCOMPLETE", "Completion data could not be read completely. Retry this calendar page.");
            }
            task.scheduleRevision = scheduleRevision(task, timeZone);
            return projectOccurrences(task, range, today, timeZone, markers);
        }));
        occurrences.push(...groups.flat());
    }
    return {
        ...listResponse(tasks, includeArchived, today, timeZone),
        calendar: { from: range.from, to: range.to, summaryScope: "PAGE", historyScope: "CURRENT_RULE_WITH_CONFIRMED_COMPLETIONS" },
        capabilities: { recurringEndDates: true, occurrenceReads: true, dateSpecificCompletion: true, newScheduleWrites: false,
            maxRangeDays: MAX_CALENDAR_DAYS, maxTasksPerPage: MAX_CALENDAR_TASKS },
        occurrences,
        pagination: { nextCursor: result.LastEvaluatedKey
            ? calendarCursor(range, context, result.LastEvaluatedKey.SK.S) : null }
    };
}

export const handler = async (event) => {
    const userId = userIdFrom(event);

    if (!userId) {
        return unauthorized();
    }
    let profile;
    try {
        ({ profile } = await requireActivePlayer(event, client, TABLE_NAME, GetItemCommand));
    } catch (error) {
        return handleApiError(error, "Get tasks active player check failed");
    }

    try {
        const userPk = `USER#${userId}`;
        const timeZone = profile.timeZone?.S ?? "UTC";
        let today;

        try {
            today = localDate(new Date(), timeZone);
        } catch (error) {
            if (error instanceof RangeError) {
                return internalServerError("Get tasks found an invalid profile time zone", error);
            }
            throw error;
        }

        const includeArchivedValue = event.queryStringParameters?.includeArchived;
        if (includeArchivedValue !== undefined && !["true", "false"].includes(includeArchivedValue)) {
            return badRequest("VALIDATION_ERROR", "includeArchived must be true or false.");
        }
        const includeArchived = includeArchivedValue === "true";
        const range = calendarRange(event.queryStringParameters ?? {});
        if (range) return response(200, await calendarPage(userPk, range, includeArchived, today, timeZone));
        const allTasks = (await queryTasks(userPk))
            .map((item) => taskResponse(item, today, timeZone))
            .sort((left, right) => (right.createdAt ?? "").localeCompare(left.createdAt ?? ""));
        const result = listResponse(allTasks, includeArchived, today, timeZone);
        if (event.queryStringParameters?.includeCapabilities === "true") {
            result.capabilities = { recurringEndDates: true, ...(process.env.ENVIRONMENT_NAME === "dev" ? { multipleDailyOccurrences: true } : {}) };
        }
        return response(200, result);
    } catch (error) {
        return handleApiError(error, "Get tasks failed");
    }
};
