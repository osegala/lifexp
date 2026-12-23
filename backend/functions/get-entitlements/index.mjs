import {
    DynamoDBClient,
    GetItemCommand
} from "@aws-sdk/client-dynamodb";
import { readResolvedEntitlement } from "./resolved-entitlement.mjs";
import { readBannerPolicy } from "./banner-policy.mjs";
import {
    authSubject,
    handleApiError,
    jsonResponse as response,
    requireActivePlayer,
    unauthorized
} from "/opt/nodejs/http.mjs";

const client = new DynamoDBClient({});
const TABLE_NAME = process.env.TABLE_NAME;

export const handler = async (event) => {
    const userId = authSubject(event);
    if (!userId) {
        return unauthorized();
    }
    try {
        await requireActivePlayer(event, client, TABLE_NAME, GetItemCommand);
    } catch (error) {
        return handleApiError(error, "Get entitlements active player check failed");
    }

    try {
        const entitlement = await readResolvedEntitlement(client, TABLE_NAME, userId, GetItemCommand);
        const bannerAds = await readBannerPolicy(client, TABLE_NAME, GetItemCommand, entitlement, userId, event.headers);
        const result = response(200, { ...entitlement, bannerAds });
        result.headers = { ...result.headers, "Cache-Control": "no-store, max-age=0" };
        return result;
    } catch (error) {
        return handleApiError(error, "Get entitlements failed");
    }
};
