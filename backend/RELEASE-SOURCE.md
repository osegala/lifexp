# Evrenthia 1.2.2 source boundaries

This tree recovers Build 37 and the reviewed backend logic. A source checkout is insufficient for production deployment. Keep the existing packaging approvals and inspect the actual CloudFormation diff independently.

## Advertising

Home and Shop banners depend on the public entitlement policy. Guild Treasury is independently gated. The client capability alone never authorizes serving. Google-signed callbacks, an account-bound attempt, a unique transaction and an atomic balance update are required for 10 coins, zero XP and at most three grants per UTC day. Attempts last ten minutes. Reviewer authorization requires a separate, revocable record lasting at most 14 days. Premium and uncertain entitlements remain ineligible.

The public source of review-access.mjs deliberately contains a non-hex marker. No SHA-256 result can match it. Synthetic tests use fictional identities. For an approved private package, restore only the verified digest literal in an isolated copy from the trusted immutable release, never from an authorization record, request or client variable. Verify module equivalence against the approved private package before use. Stop if the marker remains or the binding differs. Never commit the private copy. No activation or deployment follows from these instructions.

## Lambda source

Build 37 used the production API shared layer. GetTasks and CompleteTask bundle calendar, HTTP and award helpers. CreateTask and UpdateTask bundle the same awards but retain the shared task input validator. Build 37 supports end-date reads only. GetMe and UpdateMe bundle the nullable appearance model. Keep bundled helpers synchronized with their intended consumers, without propagating them to unrelated layer users.

UpdateMe retains the existing upstream regional timezone normalization and its regression tests. The deployed function instead validates and stores the supplied timezone. The recovered display-name and appearance changes match the deployed behavior. Resolve the timezone policy separately before deploying this function.

The SAM source defines the production parameter names. It is not the expanded CloudFormation template or a snapshot of live values. Preserve all existing parameter values, secret references and switches during any separately reviewed deployment. Do not use historical activation previews.

## Recurring task end dates after Build 37

An optional inclusive YYYY-MM-DD endDate limits a recurring series in the profile timezone. Omission preserves the current bound on edit. Explicit null removes it. One-off tasks cannot carry a bound. No backfill is required.

For a separately reviewed rollout, verify the shared scheduler in the notification worker and reminder handlers first, then the shared validator and both task writers. Publish GetTasks support last. Clients request GET /tasks?includeCapabilities=true and require capabilities.recurringEndDates=true. Independent v2 schedule fields remain disabled. Current release profiles still block these writes. Review their native and IPA guards before any future public release. Never deploy the shared layer broadly without checking each consumer.

## Local checks

Run npm ci at the repository root and in frontend. Run npm test in each location. In frontend also run npx tsc --noEmit, npx eslint . --no-cache and npm run validate:assets. From backend run sam validate --region us-east-2 and sam validate --lint --config-env prod. Use an approved existing IPA with the production variant guard for binary verification. Test data belongs in test fixtures, never in the public Pages directory.
