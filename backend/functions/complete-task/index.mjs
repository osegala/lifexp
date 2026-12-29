import { randomUUID } from "node:crypto";
import {
    DynamoDBClient,
    GetItemCommand,
    QueryCommand,
    TransactWriteItemsCommand
} from "@aws-sdk/client-dynamodb";
import {
    buildCompletionHistory,
    CompletionError,
    isoWeekId,
    localDate,
    planCompletion,
    weekday,
    weekBounds
} from "./task-completion.mjs";
import { completedOn, isRecurring, nextScheduledDate, scheduleFromItem, scheduledOn } from "./task-schedule.mjs";
import { completionPrecondition, occurrenceId, requireOccurrence, scheduleRevision } from "./task-occurrences.mjs";
import {
    achievementCatalogFromItem,
    achievementPut,
    achievementResponse,
    dailyGoalCompletionCount,
    earnedAchievementIdsFromItems,
    evaluateAchievementAwards
} from "./achievements.mjs";
import {
    buildingCatalogFromItem,
    percentageBonus,
    playerBuildingsFromItems,
    resolveBuildingEffects
} from "./building-effects.mjs";
import {
    ApiError,
    authSubject,
    errorResponse,
    handleApiError,
    jsonResponse as response,
    parseJsonBody,
    requireActivePlayer,
    requiredString,
    unauthorized
} from "./http.mjs";
import { levelInfo } from "./leveling.mjs";
import { resolveTaskReward } from "./task-rewards.mjs";
import { activityStreak } from "./activity-streak.mjs";

const client = new DynamoDBClient({});
const TABLE_NAME = process.env.TABLE_NAME;
const DEFAULTS = {
    dailyTarget: Number(process.env.DAILY_TASK_TARGET ?? 3),
    weeklyTarget: Number(process.env.WEEKLY_TASK_TARGET ?? 15),
    dailyWorldPoints: Number(process.env.DAILY_WORLD_POINTS_REWARD ?? 25),
    weeklyWorldPoints: Number(process.env.WEEKLY_WORLD_POINTS_REWARD ?? 100)
};

function numberValue(attribute, fallback = 0) {
    const value = Number(attribute?.N ?? fallback);
    return Number.isFinite(value) ? value : fallback;
}

function repeatDays(item) {
    if (item.repeatDays?.L) {
        return item.repeatDays.L.map((value) => value.S).filter(Boolean);
    }
    return item.repeatDays?.SS ?? [];
}

function taskFrom(item, taskId) {
    const reward = resolveTaskReward({
        taskSize: item.taskSize?.S,
        xpReward: item.xpReward?.N,
        coinReward: item.coinReward?.N
    });
    return {
        taskId: item.taskId?.S ?? taskId,
        title: item.title?.S ?? "",
        description: item.description?.S ?? null,
        taskSize: reward.taskSize,
        repeatType: item.repeatType?.S ?? "NONE",
        repeatDays: repeatDays(item),
        startDate: item.startDate?.S ?? null,
        endDate: item.endDate?.S ?? null,
        dueTime: item.dueTime?.S ?? null,
        ...(Object.hasOwn(item, "dailyTimes") ? { dailyTimes: scheduleFromItem(item).dailyTimes } : {}),
        active: item.active?.BOOL !== false,
        archived: item.archived?.BOOL === true,
        completed: item.completed?.BOOL === true,
        completedAt: item.completedAt?.S ?? null,
        currentStreak: numberValue(item.currentStreak),
        bestStreak: numberValue(item.bestStreak),
        lastCompletedDate: item.lastCompletedDate?.S ?? null,
        lastCompletedAt: item.lastCompletedAt?.S ?? null,
        xpReward: reward.xp,
        coinReward: reward.coins,
        createdAt: item.createdAt?.S ?? null,
        updatedAt: item.updatedAt?.S ?? null,
        everHadDailyTimes: item.everHadDailyTimes?.BOOL === true,
        scheduleSchemaVersion: item.scheduleSchemaVersion ? Number(item.scheduleSchemaVersion.N) : 1
    };
}

function profileFrom(item) {
    return {
        displayName: item.displayName?.S ?? "Adventurer",
        timeZone: item.timeZone?.S ?? "UTC",
        xp: numberValue(item.xp),
        coins: numberValue(item.coins),
        worldPoints: numberValue(item.worldPoints),
        tasksCompleted: numberValue(item.tasksCompleted)
    };
}

function statsFrom(item) {
    return {
        tasksCompleted: numberValue(item?.tasksCompleted),
        goalRewarded: item?.goalRewarded?.BOOL === true,
        hasTasksCompleted: item?.tasksCompleted?.N != null
    };
}

async function getItem(key) {
    const result = await client.send(new GetItemCommand({
        TableName: TABLE_NAME,
        Key: key,
        ConsistentRead: true
    }));
    return result.Item;
}

async function queryPrefix(pk, prefix) {
    const items = [];
    let ExclusiveStartKey;

    do {
        const result = await client.send(new QueryCommand({
            TableName: TABLE_NAME,
            KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
            ExpressionAttributeValues: {
                ":pk": { S: pk },
                ":prefix": { S: prefix }
            },
            ConsistentRead: true,
            ExclusiveStartKey
        }));
        items.push(...(result.Items ?? []));
        ExclusiveStartKey = result.LastEvaluatedKey;
    } while (ExclusiveStartKey);

    return items;
}

function taskUpdate(taskKey, plan, today, now, timeZone) {
    if (!plan.recurring) {
        return {
            Update: {
                TableName: TABLE_NAME,
                Key: taskKey,
                UpdateExpression: "SET #completed = :true, #completedAt = :now, #updatedAt = :now, #completedLocalDate = :today, #completedTimeZone = :timeZone",
                ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK) AND (attribute_not_exists(#archived) OR #archived = :false) AND (attribute_not_exists(#active) OR #active = :true) AND (attribute_not_exists(#completed) OR #completed = :false)",
                ExpressionAttributeNames: {
                    "#archived": "archived",
                    "#active": "active",
                    "#completed": "completed",
                    "#completedAt": "completedAt",
                    "#updatedAt": "updatedAt",
                    "#completedLocalDate": "completedLocalDate",
                    "#completedTimeZone": "completedTimeZone"
                },
                ExpressionAttributeValues: {
                    ":true": { BOOL: true },
                    ":false": { BOOL: false },
                    ":now": { S: now },
                    ":today": { S: today },
                    ":timeZone": { S: timeZone }
                }
            }
        };
    }

    return {
        Update: {
            TableName: TABLE_NAME,
            Key: taskKey,
            UpdateExpression: "SET #lastCompletedDate = :today, #lastCompletedAt = :now, #currentStreak = :currentStreak, #bestStreak = :bestStreak, #updatedAt = :now",
            ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK) AND (attribute_not_exists(#archived) OR #archived = :false) AND (attribute_not_exists(#active) OR #active = :true) AND (attribute_not_exists(#lastCompletedDate) OR #lastCompletedDate <> :today)",
            ExpressionAttributeNames: {
                "#archived": "archived",
                "#active": "active",
                "#lastCompletedDate": "lastCompletedDate",
                "#lastCompletedAt": "lastCompletedAt",
                "#currentStreak": "currentStreak",
                "#bestStreak": "bestStreak",
                "#updatedAt": "updatedAt"
            },
            ExpressionAttributeValues: {
                ":true": { BOOL: true },
                ":false": { BOOL: false },
                ":today": { S: today },
                ":now": { S: now },
                ":currentStreak": { N: String(plan.currentStreak) },
                ":bestStreak": { N: String(plan.taskBestStreak) }
            }
        }
    };
}

function profileUpdate(profileKey, profileItem, plan, now) {
    const values = {
        ":xp": { N: String(plan.xp) },
        ":coins": { N: String(plan.coins) },
        ":one": { N: "1" },
        ":worldPoints": { N: String(plan.worldPoints) },
        ":level": { N: String(plan.progression.level) },
        ":now": { S: now }
    };
    const conditions = ["attribute_exists(PK)"];
    if (profileItem.timeZone?.S) {
        conditions.push("#timeZone = :expectedTimeZone");
        values[":expectedTimeZone"] = profileItem.timeZone;
    } else conditions.push("attribute_not_exists(#timeZone)");
    for (const field of ["xp", "coins", "worldPoints", "tasksCompleted"]) {
        const name = `#${field}`;
        const expected = `:expected${field[0].toUpperCase()}${field.slice(1)}`;
        if (profileItem[field]?.N == null) {
            conditions.push(`attribute_not_exists(${name})`);
        } else {
            conditions.push(`${name} = ${expected}`);
            values[expected] = { N: profileItem[field].N };
        }
    }

    return {
        Update: {
            TableName: TABLE_NAME,
            Key: profileKey,
            UpdateExpression: "SET #level = :level, #updatedAt = :now, #lastTaskCompletedAt = :now ADD #xp :xp, #coins :coins, #tasksCompleted :one, #worldPoints :worldPoints",
            ConditionExpression: conditions.join(" AND "),
            ExpressionAttributeNames: {
                "#xp": "xp",
                "#timeZone": "timeZone",
                "#coins": "coins",
                "#tasksCompleted": "tasksCompleted",
                "#worldPoints": "worldPoints",
                "#level": "level",
                "#updatedAt": "updatedAt",
                "#lastTaskCompletedAt": "lastTaskCompletedAt"
            },
            ExpressionAttributeValues: values
        }
    };
}

function statsUpdate(userPk, period, date, state, goal, xp, coins, now) {
    const daily = period === "DAY";
    const names = {
        "#entityType": "entityType",
        "#period": daily ? "date" : "weekId",
        "#updatedAt": "updatedAt",
        "#tasksCompleted": "tasksCompleted",
        "#xpEarned": "xpEarned",
        "#coinsEarned": "coinsEarned"
    };
    const values = {
        ":entityType": { S: daily ? "DAILY_STATS" : "WEEKLY_STATS" },
        ":period": { S: date },
        ":updatedAt": { S: now },
        ":one": { N: "1" },
        ":xp": { N: String(xp) },
        ":coins": { N: String(coins) }
    };
    const sets = [
        "#entityType = :entityType",
        "#period = :period",
        "#updatedAt = :updatedAt"
    ];
    const additions = ["#tasksCompleted :one", "#xpEarned :xp", "#coinsEarned :coins"];
    const conditions = [];

    if (state.hasTasksCompleted) {
        values[":expectedTasksCompleted"] = { N: String(state.tasksCompleted) };
        conditions.push("#tasksCompleted = :expectedTasksCompleted");
    } else {
        conditions.push("attribute_not_exists(#tasksCompleted)");
    }

    if (goal.awarded) {
        names["#goalRewarded"] = "goalRewarded";
        names["#goalRewardedAt"] = "goalRewardedAt";
        names["#goalWorldPoints"] = "goalWorldPoints";
        values[":false"] = { BOOL: false };
        values[":true"] = { BOOL: true };
        values[":goalRewardedAt"] = { S: now };
        values[":goalWorldPoints"] = { N: String(goal.worldPoints) };
        sets.push("#goalRewarded = :true", "#goalRewardedAt = :goalRewardedAt");
        sets.push("#goalWorldPoints = :goalWorldPoints");
        conditions.push("(attribute_not_exists(#goalRewarded) OR #goalRewarded = :false)");
    }

    return {
        Update: {
            TableName: TABLE_NAME,
            Key: {
                PK: { S: userPk },
                SK: { S: `STATS#${period}#${date}` }
            },
            UpdateExpression: `SET ${sets.join(", ")} ADD ${additions.join(", ")}`,
            ConditionExpression: conditions.join(" AND "),
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values
        }
    };
}

function completionHistoryPut(userPk, history) {
    return {
        Put: {
            TableName: TABLE_NAME,
            Item: {
                PK: { S: userPk },
                SK: { S: `COMPLETION_HISTORY#${history.completedAt}#${history.completionId}` },
                entityType: { S: "TASK_COMPLETION_HISTORY" },
                completionId: { S: history.completionId },
                taskId: { S: history.taskId },
                taskTitle: { S: history.taskTitle },
                taskDescription: history.taskDescription == null
                    ? { NULL: true }
                    : { S: history.taskDescription },
                repeatType: { S: history.repeatType },
                repeatDays: { L: history.repeatDays.map((day) => ({ S: day })) },
                completedAt: { S: history.completedAt },
                localDate: { S: history.localDate },
                timeZone: { S: history.timeZone },
                xpEarned: { N: String(history.xpEarned) },
                coinsEarned: { N: String(history.coinsEarned) },
                worldPointsEarned: { N: String(history.worldPointsEarned) },
                currentStreak: { N: String(history.currentStreak) },
                bestStreak: { N: String(history.bestStreak) }
            },
            ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
        }
    };
}

function completionResponse(task, profile, plan, timeZone, today, now, weekStart, weekEnd) {
    return {
        task: {
            taskId: task.taskId,
            title: task.title,
            description: task.description,
            taskSize: task.taskSize,
            repeatType: task.repeatType,
            repeatDays: task.repeatDays,
            startDate: task.startDate,
            endDate: task.endDate,
            dueTime: task.dueTime,
            nextScheduledDate: plan.recurring ? nextScheduledDate(task, today, true) : null,
            active: task.active,
            completed: plan.recurring ? task.completed : true,
            completedAt: plan.recurring ? task.completedAt : now,
            completedToday: true,
            isScheduledToday: true,
            isDueToday: false,
            currentStreak: plan.recurring ? plan.currentStreak : 0,
            bestStreak: plan.recurring ? plan.taskBestStreak : task.bestStreak,
            lastCompletedDate: plan.recurring ? today : task.lastCompletedDate,
            lastCompletedAt: plan.recurring ? now : task.lastCompletedAt,
            xpReward: plan.rewardBreakdown.base.xp,
            coinReward: plan.rewardBreakdown.base.coins,
            createdAt: task.createdAt,
            updatedAt: now
        },
        rewards: {
            xp: plan.xp,
            coins: plan.coins,
            worldPoints: plan.worldPoints,
            ...plan.rewardBreakdown
        },
        goalRewards: {
            daily: {
                awarded: plan.daily.awarded,
                worldPoints: plan.daily.worldPoints,
                tasksCompleted: plan.daily.tasksCompleted,
                target: plan.daily.target,
                goalRewarded: plan.daily.goalRewarded,
                date: today
            },
            weekly: {
                awarded: plan.weekly.awarded,
                worldPoints: plan.weekly.worldPoints,
                tasksCompleted: plan.weekly.tasksCompleted,
                target: plan.weekly.target,
                goalRewarded: plan.weekly.goalRewarded,
                weekId: isoWeekId(today),
                startDate: weekStart,
                endDate: weekEnd
            }
        },
        streak: plan.responseStreak,
        activityStreak: plan.activityStreak,
        progression: plan.progression,
        player: {
            ...plan.player,
            displayName: profile.displayName,
            timeZone
        },
        time: {
            timeZone,
            date: today,
            weekday: weekday(today),
            completedAt: now
        },
        newAchievements: plan.newAchievements.map(achievementResponse)
    };
}

const scheduleGuardFields = ["updatedAt", "archived", "active", "lastCompletedDate", "completedAt", "repeatType",
    "repeatDays", "completed", "startDate", "endDate", "dueTime", "dailyTimes", "everHadDailyTimes", "taskSize", "xpReward", "coinReward", "createdAt", "scheduleSchemaVersion"];

function unchangedFields(key, item, fields) {
    const names = {}, values = {}, conditions = ["attribute_exists(PK)"];
    for (const field of fields) {
        const name = "#guard_" + field, value = ":guard_" + field;
        names[name] = field;
        if (item[field]) {
            values[value] = item[field];
            conditions.push(name + " = " + value);
        } else conditions.push("attribute_not_exists(" + name + ")");
    }
    return { ConditionCheck: { TableName: TABLE_NAME, Key: key, ConditionExpression: conditions.join(" AND "),
        ExpressionAttributeNames: names, ...(Object.keys(values).length ? { ExpressionAttributeValues: values } : {}) } };
}

async function complete(userPk, taskId, expected) {
    const taskKey = { PK: { S: userPk }, SK: { S: `TASK#${taskId}` } };
    const profileKey = { PK: { S: userPk }, SK: { S: "PROFILE" } };

    for (let attempt = 0; attempt < 3; attempt++) {
        const [profileItem, taskItem] = await Promise.all([
            getItem(profileKey),
            getItem(taskKey)
        ]);

        if (!profileItem) {
            return { statusCode: 404, code: "PROFILE_NOT_FOUND", message: "Player profile not found." };
        }
        if (!taskItem) {
            return { statusCode: 404, code: "TASK_NOT_FOUND", message: "Task not found." };
        }

        const profile = profileFrom(profileItem);
        const task = taskFrom(taskItem, taskId);
        const timeZone = profile.timeZone;
        const clock = new Date();
        let today;

        try {
            today = localDate(clock, timeZone);
        } catch (error) {
            if (error instanceof RangeError) {
                throw new Error("PROFILE.timeZone is invalid", { cause: error });
            }
            throw error;
        }

        const now = clock.toISOString();
        requireOccurrence(task, today, timeZone, expected);
        const time = expected?.occurrenceTime;
        if (time && (process.env.ENVIRONMENT_NAME !== "dev" || !scheduledOn(task, today))) {
            throw new ApiError(409, "TASK_NOT_DUE", "This check-in is unavailable.");
        }
        const { start: weekStart, end: weekEnd } = weekBounds(today);
        const weekId = isoWeekId(today);
        const recurring = isRecurring(task);
        const completionKey = recurring
            ? { PK: { S: userPk }, SK: { S: `COMPLETION#${taskId}#${today}` } }
            : null;
        const dailyStatsKey = {
            PK: { S: userPk },
            SK: { S: `STATS#DAY#${today}` }
        };
        const weeklyStatsKey = {
            PK: { S: userPk },
            SK: { S: `STATS#WEEK#${weekId}` }
        };
        const occurrence = expected && {
            occurrenceId: occurrenceId(task, expected.occurrenceDate) + (time ? "#" + time : ""), taskId,
            occurrenceDate: expected.occurrenceDate, timeZone, completedLocalDate: today,
            scheduleRevision: scheduleRevision(task, timeZone), ...(time ? { occurrenceTime: time } : {})
        };
        const existingMarker = time ? await getItem(completionKey) : null;
        const checks = existingMarker?.checkIns?.M ?? {};
        if (time && Object.hasOwn(checks, time)) {
            return { statusCode: 409, code: "TASK_ALREADY_COMPLETED", message: "This check-in is already completed." };
        }
        if (time && Object.keys(checks).length >= 8) {
            return { statusCode: 409, code: "DAILY_CHECK_IN_LIMIT", message: "This task has reached eight check-ins today." };
        }
        if (time && (existingMarker || completedOn(task, today, timeZone))) {
            const writes = [
                unchangedFields(profileKey, profileItem, ["timeZone", "onboardingCompleted", "deletedAt", "accountStatus"]),
                unchangedFields(taskKey, taskItem, scheduleGuardFields),
                existingMarker ? { Update: {
                    TableName: TABLE_NAME, Key: completionKey,
                    UpdateExpression: "SET #checkIns = :next",
                    ConditionExpression: "attribute_exists(PK) AND " + (existingMarker.checkIns ? "#checkIns = :old" : "attribute_not_exists(#checkIns)"),
                    ExpressionAttributeNames: { "#checkIns": "checkIns" },
                    ExpressionAttributeValues: { ":next": { M: { ...checks, [time]: { S: now } } },
                        ...(existingMarker.checkIns ? { ":old": existingMarker.checkIns } : {}) }
                } } : { Put: {
                    TableName: TABLE_NAME,
                    Item: { ...completionKey, taskId: { S: taskId }, completionDate: { S: today },
                        completedAt: { S: task.lastCompletedAt ?? task.completedAt ?? now }, timeZone: { S: timeZone },
                        checkIns: { M: { [time]: { S: now } } } },
                    ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
                } }
            ];
            try {
                if (localDate(new Date(), timeZone) !== today) continue;
                await client.send(new TransactWriteItemsCommand({ TransactItems: writes }));
                return { statusCode: 200, body: { checkInOnly: true, occurrence } };
            } catch (error) {
                if (["TransactionCanceledException", "TransactionConflictException"].includes(error.name)) continue;
                throw error;
            }
        }
        const [
            dailyStatsItems,
            weeklyStatsItem,
            catalogItems,
            userAchievementItems,
            completionItem,
            buildingCatalogItems,
            playerBuildingItems
        ] = await Promise.all([
            queryPrefix(userPk, "STATS#DAY#"),
            getItem(weeklyStatsKey),
            queryPrefix("CATALOG#ACHIEVEMENTS", "ACHIEVEMENT#"),
            queryPrefix(userPk, "ACHIEVEMENT#"),
            completionKey ? getItem(completionKey) : null,
            queryPrefix("CATALOG#BUILDINGS", "BUILDING#"),
            queryPrefix(userPk, "BUILDING#")
        ]);
        if (time && completionItem) continue;
        const dailyStatsItem = dailyStatsItems.find((item) => item.SK?.S === dailyStatsKey.SK.S);
        const dailyStats = statsFrom(dailyStatsItem);
        const weeklyStats = statsFrom(weeklyStatsItem);
        const earnedAchievementIds = earnedAchievementIdsFromItems(userAchievementItems);
        const { effects } = resolveBuildingEffects(
            buildingCatalogItems.map(buildingCatalogFromItem),
            playerBuildingsFromItems(playerBuildingItems)
        );
        const baseXp = task.xpReward;
        const baseCoins = task.coinReward;
        let plan;

        try {
            plan = planCompletion({
                task,
                profile,
                dailyStats,
                weeklyStats,
                completionExists: Boolean(completionItem),
                today,
                now,
                defaults: DEFAULTS,
                baseReward: { xp: baseXp, coins: baseCoins },
                progressionForXp: levelInfo,
                rewardBonuses: {
                    xp: percentageBonus(baseXp, effects.taskXpBonusPercent),
                    coins: percentageBonus(baseCoins, effects.taskCoinBonusPercent),
                    dailyWorldPoints: effects.dailyWorldPointsBonus,
                    weeklyWorldPoints: effects.weeklyWorldPointsBonus
                }
            });
        } catch (error) {
            if (error instanceof CompletionError) {
                return { statusCode: error.statusCode, code: error.code, message: error.message };
            }
            throw error;
        }

        const previousActivity = activityStreak(dailyStatsItems, today);
        plan.activityStreak = {
            ...activityStreak(dailyStatsItems, today, true),
            increased: !previousActivity.completedToday
        };

        plan.newAchievements = evaluateAchievementAwards({
            catalog: catalogItems.map(achievementCatalogFromItem),
            earnedAchievementIds,
            progress: {
                ...plan.achievementProgress,
                dailyGoalsCompleted: dailyGoalCompletionCount(
                    dailyStatsItems,
                    plan.daily.awarded ? today : null
                )
            },
            allowedTypes: [
                "TASKS_COMPLETED",
                "LEVEL_REACHED",
                "COINS_OWNED",
                "WORLD_POINTS_OWNED",
                "STREAK_REACHED",
                "DAILY_GOALS_COMPLETED",
                "ACHIEVEMENTS_EARNED"
            ],
            now
        });

        const transaction = [];

        if (plan.createCompletionRecord) {
            transaction.push({
                Put: {
                    TableName: TABLE_NAME,
                    Item: {
                        ...completionKey,
                        entityType: { S: "TASK_COMPLETION" },
                        taskId: { S: taskId },
                        completionDate: { S: today },
                        timeZone: { S: timeZone },
                        completedAt: { S: now },
                        repeatType: { S: task.repeatType },
                        xpAwarded: { N: String(plan.xp) },
                        coinsAwarded: { N: String(plan.coins) },
                        ...(time ? { checkIns: { M: { [time]: { S: now } } } } : {})
                    },
                    ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
                }
            });
        }

        const history = buildCompletionHistory({
            completionId: randomUUID(),
            task,
            plan,
            now,
            today,
            timeZone
        });
        transaction.push(completionHistoryPut(userPk, history));

        const taskWrite = taskUpdate(taskKey, plan, today, now, timeZone);
        taskWrite.Update.ConditionExpression += taskItem.updatedAt?.S
            ? " AND #updatedAt = :expectedUpdatedAt" : " AND attribute_not_exists(#updatedAt)";
        if (taskItem.updatedAt?.S) taskWrite.Update.ExpressionAttributeValues[":expectedUpdatedAt"] = taskItem.updatedAt;
        // Timestamp equality alone cannot detect an edit within the same millisecond.
        const guard = unchangedFields(taskKey, taskItem, scheduleGuardFields.filter(field => field !== "updatedAt")).ConditionCheck;
        taskWrite.Update.ConditionExpression += " AND " + guard.ConditionExpression;
        Object.assign(taskWrite.Update.ExpressionAttributeNames, guard.ExpressionAttributeNames);
        Object.assign(taskWrite.Update.ExpressionAttributeValues, guard.ExpressionAttributeValues);
        transaction.push(
            taskWrite,
            profileUpdate(profileKey, profileItem, plan, now),
            statsUpdate(userPk, "DAY", today, dailyStats, plan.daily, plan.xp, plan.coins, now),
            statsUpdate(userPk, "WEEK", weekId, weeklyStats, plan.weekly, plan.xp, plan.coins, now),
            ...plan.newAchievements.map((achievement) => achievementPut(TABLE_NAME, userPk, achievement))
        );

        try {
            // Do not commit a stale local-day precondition after a slow read across midnight.
            if (localDate(new Date(), timeZone) !== today) continue;
            await client.send(new TransactWriteItemsCommand({
                TransactItems: transaction,
                ClientRequestToken: randomUUID()
            }));

            return {
                statusCode: 200,
                body: {
                    ...completionResponse(task, profile, plan, timeZone, today, now, weekStart, weekEnd),
                    ...(occurrence ? { occurrence } : {})
                }
            };
        } catch (error) {
            if (error.name !== "TransactionCanceledException" && error.name !== "TransactionConflictException") {
                throw error;
            }

            if (!time && completionKey && await getItem(completionKey)) {
                return { statusCode: 409, code: "TASK_ALREADY_COMPLETED", message: "Task has already been completed today." };
            }

            if (!completionKey && (await getItem(taskKey))?.completed?.BOOL === true) {
                return { statusCode: 409, code: "TASK_ALREADY_COMPLETED", message: "Task has already been completed." };
            }
        }
    }

    throw new Error("Completion transaction could not be committed after retries");
}

export const handler = async (event) => {
    const userId = authSubject(event);
    let taskId;

    if (!userId) {
        return unauthorized();
    }
    try {
        await requireActivePlayer(event, client, TABLE_NAME, GetItemCommand);
    } catch (error) {
        return handleApiError(error, "Complete task active player check failed");
    }
    try {
        taskId = requiredString(event.pathParameters ?? {}, "taskId");
    } catch (error) {
        return handleApiError(error, "Complete task path validation failed");
    }

    let expected = null;
    if (event.body) {
        try {
            expected = completionPrecondition(parseJsonBody(event));
        } catch (error) {
            return handleApiError(error, "Complete task JSON parsing failed");
        }
    }

    try {
        const result = await complete(`USER#${userId}`, taskId, expected);
        return result.statusCode === 200
            ? response(200, result.body)
            : errorResponse(result.statusCode, result.code, result.message, result.details);
    } catch (error) {
        return handleApiError(error, "Complete task failed");
    }
};
