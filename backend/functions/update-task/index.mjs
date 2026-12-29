import {
    DynamoDBClient,
    GetItemCommand,
    UpdateItemCommand,
    QueryCommand,
    TransactWriteItemsCommand
} from "@aws-sdk/client-dynamodb";
import {
    authSubject,
    badRequest,
    conflict,
    handleApiError,
    internalServerError,
    jsonResponse as response,
    notFound,
    parseJsonBody,
    requireActivePlayer,
    requiredString,
    unauthorized
} from "/opt/nodejs/http.mjs";
import { validateTaskPatch } from "/opt/nodejs/task-input.mjs";
import { resolveTaskReward, rewardForTaskSize } from "./task-rewards.mjs";
import { localDate } from "/opt/nodejs/dates.mjs";
import { notificationWakeups } from "/opt/nodejs/notification-wakeup.mjs";

const client = new DynamoDBClient({});
const TABLE_NAME = process.env.TABLE_NAME;
function storedRepeatDays(item) {
    if (item.repeatDays?.L) {
        return item.repeatDays.L.map((value) => value.S).filter(Boolean);
    }
    return item.repeatDays?.SS ?? [];
}

function taskResponse(item) {
    const repeatDays = storedRepeatDays(item);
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
        repeatDays,
        startDate: item.startDate?.S ?? null,
        endDate: item.endDate?.S ?? null,
        dueTime: item.dueTime?.S ?? null,
        ...(item.everHadDailyTimes?.BOOL ? { everHadDailyTimes: true } : {}),
        ...(item.dailyTimes?.L ? { dailyTimes: item.dailyTimes.L.map(time => time.S) } : {}),
        active: item.active?.BOOL !== false,
        completed: item.completed?.BOOL === true,
        completedAt: item.completedAt?.S ?? null,
        currentStreak: Number(item.currentStreak?.N ?? 0),
        bestStreak: Number(item.bestStreak?.N ?? 0),
        xpReward: reward.xp,
        coinReward: reward.coins,
        lastCompletedDate: item.lastCompletedDate?.S ?? null,
        lastCompletedAt: item.lastCompletedAt?.S ?? null,
        createdAt: item.createdAt?.S ?? null,
        updatedAt: item.updatedAt?.S ?? null
    };
}

export const handler = async (event) => {
    const userId = authSubject(event);
    let taskId;

    if (!userId) {
        return unauthorized();
    }
    let profile;
    try {
        ({ profile } = await requireActivePlayer(event, client, TABLE_NAME, GetItemCommand));
    } catch (error) {
        return handleApiError(error, "Update task active player check failed");
    }
    try {
        taskId = requiredString(event.pathParameters ?? {}, "taskId");
    } catch (error) {
        return handleApiError(error, "Update task path validation failed");
    }

    let body;
    try {
        body = parseJsonBody(event);
    } catch (error) {
        return handleApiError(error, "Update task JSON parsing failed");
    }

    if (Object.hasOwn(body ?? {}, "dailyTimes") && process.env.ENVIRONMENT_NAME !== "dev") {
        return conflict("DAILY_TIMES_UNAVAILABLE", "Multiple daily times are unavailable on this server.");
    }

    const key = {
        PK: { S: `USER#${userId}` },
        SK: { S: `TASK#${taskId}` }
    };

    try {
        const existingResult = await client.send(new GetItemCommand({
            TableName: TABLE_NAME,
            Key: key,
            ConsistentRead: true
        }));
        const existing = existingResult.Item;

        if (!existing) {
            return notFound("TASK_NOT_FOUND", "Task not found.");
        }
        if (existing.archived?.BOOL === true) {
            return conflict("TASK_ARCHIVED", "Archived tasks cannot be edited.");
        }

        let patch;
        try {
            const created = Date.parse(existing.createdAt?.S);
            patch = validateTaskPatch(body, {
                hasDailyTimes: Object.hasOwn(existing, "dailyTimes"),
                repeatType: existing.repeatType?.S ?? "NONE",
                repeatDays: storedRepeatDays(existing),
                startDate: existing.startDate?.S ?? null,
                endDate: existing.endDate?.S ?? null,
                defaultStartDate: body?.endDate || existing.endDate?.S
                    ? localDate(Number.isFinite(created) ? new Date(created) : new Date(), profile.timeZone?.S ?? "UTC")
                    : null
            });
        } catch (error) {
            return handleApiError(error, "Update task validation failed");
        }

        if (existing.scheduleSchemaVersion && !(existing.scheduleSchemaVersion.N === "1" || (existing.scheduleSchemaVersion.N === "3" && existing.everHadDailyTimes?.BOOL))) {
            return conflict("UNSUPPORTED_TASK_SCHEDULE", "This task's schedule is unavailable.");
        }
        if ((existing.everHadDailyTimes?.BOOL || existing.dailyTimes) && patch.repeatType === "NONE") {
            return conflict("TASK_REPEAT_REQUIRED", "A task with daily check-ins must remain recurring.");
        }
        const names = { "#updatedAt": "updatedAt", "#archived": "archived" };
        const values = { ":updatedAt": { S: new Date().toISOString() }, ":false": { BOOL: false } };
        const setExpressions = ["#updatedAt = :updatedAt"];
        const removeExpressions = [];
        let versionCondition = existing.updatedAt?.S
            ? "#updatedAt = :expectedUpdatedAt" : "attribute_not_exists(#updatedAt)";
        if (existing.updatedAt?.S) values[":expectedUpdatedAt"] = existing.updatedAt;

        // Guard the feature marker even if two edits share an updatedAt timestamp.
        names["#priorDailyTimes"] = "dailyTimes";
        versionCondition += existing.dailyTimes ? " AND #priorDailyTimes = :priorDailyTimes" : " AND attribute_not_exists(#priorDailyTimes)";
        if (existing.dailyTimes) values[":priorDailyTimes"] = existing.dailyTimes;

        names["#priorTimedHistory"] = "everHadDailyTimes";
        versionCondition += existing.everHadDailyTimes
            ? " AND #priorTimedHistory = :priorTimedHistory" : " AND attribute_not_exists(#priorTimedHistory)";
        if (existing.everHadDailyTimes) values[":priorTimedHistory"] = existing.everHadDailyTimes;

        for (const field of ["startDate", "endDate", "dueTime"]) {
            if (!(field in patch)) continue;
            names[`#${field}`] = field;
            if (patch[field] == null) removeExpressions.push(`#${field}`);
            else {
                values[`:${field}`] = { S: patch[field] };
                setExpressions.push(`#${field} = :${field}`);
            }
        }

        if ("dailyTimes" in patch) {
            names["#dailyTimes"] = "dailyTimes";
            if (patch.dailyTimes === null) removeExpressions.push("#dailyTimes");
            else {
                values[":dailyTimes"] = { L: patch.dailyTimes.map(S => ({ S })) };
                names["#timedScheduleVersion"] = "scheduleSchemaVersion";
                values[":timedScheduleVersion"] = { N: "3" };
                setExpressions.push("#timedScheduleVersion = :timedScheduleVersion");
                if (!existing.everHadDailyTimes?.BOOL) {
                    names["#everHadDailyTimes"] = "everHadDailyTimes";
                    values[":everHadDailyTimes"] = { BOOL: true };
                    setExpressions.push("#everHadDailyTimes = :everHadDailyTimes");
                }
                setExpressions.push("#dailyTimes = :dailyTimes");
            }
        }

        if ("title" in patch) {
            names["#title"] = "title";
            values[":title"] = { S: patch.title };
            setExpressions.push("#title = :title");
        }

        if ("description" in patch) {
            names["#description"] = "description";
            if (patch.description == null) {
                removeExpressions.push("#description");
            } else {
                values[":description"] = { S: patch.description };
                setExpressions.push("#description = :description");
            }
        }

        if ("active" in patch) {
            names["#active"] = "active";
            values[":active"] = { BOOL: patch.active };
            setExpressions.push("#active = :active");
        }

        if ("taskSize" in patch) {
            const reward = rewardForTaskSize(patch.taskSize);
            names["#taskSize"] = "taskSize";
            names["#xpReward"] = "xpReward";
            names["#coinReward"] = "coinReward";
            values[":taskSize"] = { S: patch.taskSize };
            values[":xpReward"] = { N: String(reward.xp) };
            values[":coinReward"] = { N: String(reward.coins) };
            setExpressions.push(
                "#taskSize = :taskSize",
                "#xpReward = :xpReward",
                "#coinReward = :coinReward"
            );
        }

        const repeatType = patch.repeatType ?? existing.repeatType?.S ?? "NONE";
        const scheduleChanged = repeatType !== (existing.repeatType?.S ?? "NONE")
            || ("repeatDays" in patch && [...patch.repeatDays].sort().join() !== storedRepeatDays(existing).sort().join())
            || ("startDate" in patch && patch.startDate !== (existing.startDate?.S ?? null));
        if (scheduleChanged) {
            // A new rule starts a new streak, but never erases completion/duplicate guards or best streak.
            names["#currentStreak"] = "currentStreak";
            values[":zero"] = { N: "0" };
            setExpressions.push("#currentStreak = :zero");
        }
        if ("repeatType" in patch) {
            names["#repeatType"] = "repeatType";
            values[":repeatType"] = { S: repeatType };
            setExpressions.push("#repeatType = :repeatType");
        }

        if ("repeatDays" in patch || ("repeatType" in patch && repeatType !== "WEEKLY")) {
            const repeatDays = repeatType === "WEEKLY"
                ? patch.repeatDays ?? storedRepeatDays(existing)
                : [];
            names["#repeatDays"] = "repeatDays";
            values[":repeatDays"] = { L: repeatDays.map((day) => ({ S: day })) };
            setExpressions.push("#repeatDays = :repeatDays");
        }

        const updateExpression = [
            `SET ${setExpressions.join(", ")}`,
            removeExpressions.length ? `REMOVE ${removeExpressions.join(", ")}` : ""
        ].filter(Boolean).join(" ");

        const request = {
            TableName: TABLE_NAME,
            Key: key,
            UpdateExpression: updateExpression,
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values,
            ConditionExpression: `attribute_exists(PK) AND attribute_exists(SK) AND (attribute_not_exists(#archived) OR #archived = :false) AND ${versionCondition}`,
            ReturnValues: "ALL_NEW"
        };
        const affectsReminders = ["repeatType", "repeatDays", "startDate", "endDate", "dueTime", "dailyTimes", "active"].some(field => field in patch);
        const wakeups = affectsReminders ? await notificationWakeups(client, QueryCommand, TABLE_NAME, key.PK.S, values[":updatedAt"].S, taskId) : [];
        let result;
        if (wakeups.length) {
            const { ReturnValues: _returnValues, ...update } = request;
            await client.send(new TransactWriteItemsCommand({ TransactItems: [{ Update: update }, ...wakeups] }));
            result = { Attributes: (await client.send(new GetItemCommand({ TableName: TABLE_NAME, Key: key, ConsistentRead: true }))).Item };
        } else result = await client.send(new UpdateItemCommand(request));

        return response(200, taskResponse(result.Attributes));
    } catch (error) {
        if (["ConditionalCheckFailedException", "TransactionCanceledException"].includes(error.name)) {
            return conflict("TASK_CHANGED", "Task changed while saving. Refresh and try again.");
        }
        return internalServerError("Update task failed", error);
    }
};
