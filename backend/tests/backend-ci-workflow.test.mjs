import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const workflow = readFileSync(`${repository}/.github/workflows/backend-ci.yml`, "utf8");
const localValidation = workflow.match(/^  local-validation:[\s\S]*?(?=^  deployed-dev-read-only:)/m)?.[0] ?? "";
const deployedIntegration = workflow.match(/^  deployed-dev-read-only:[\s\S]*$/m)?.[0] ?? "";
const deployedIntegrationCondition = deployedIntegration.match(/^    if: >-\n([\s\S]*?)(?=^    runs-on:)/m)?.[1] ?? "";

test("backend CI runs local validation for pushes, pull requests, and manual dispatch", () => {
    assert.match(workflow, /^on:\n[\s\S]*?^  push:/m);
    assert.match(workflow, /^  pull_request:\n    branches: \[main\]\n  workflow_dispatch:/m);
    assert.match(workflow, /^  workflow_dispatch:/m);
    assert.match(workflow, /backend\/\*\*/);
    assert.match(localValidation, /actions\/checkout@[a-f0-9]{40} # v7\./);
    assert.match(localValidation, /actions\/setup-node@[a-f0-9]{40} # v7\.[\s\S]*?node-version: "22"/);
    assert.match(localValidation, /aws-actions\/setup-sam@[a-f0-9]{40} # v3[\s\S]*?use-installer: true/);
    assert.match(localValidation, /defaults:\n\s+run:\n\s+working-directory: backend/);
    assert.match(localValidation, /for dir in functions layers shared seeds scripts tests/);
    assert.match(localValidation, /\[ -d "\$dir" \] \|\| continue/);
    assert.match(localValidation, /find "\$dir"[\s\S]*?node --check "\$file"/);
    assert.match(localValidation, /run: node --test/);
    assert.match(localValidation, /run: sam validate --lint --template-file template\.yaml/);
    assert.match(localValidation, /run: sam build --template-file template\.yaml/);
    assert.match(workflow, /group: backend-ci-\$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}/);
    assert.match(workflow, /cancel-in-progress: true/);
});

test("the required backend check runs unconditionally without AWS access on main PRs", () => {
    assert.match(localValidation, /^    name: Local backend validation$/m);
    assert.doesNotMatch(localValidation, /^\s+(if|needs|continue-on-error|environment|permissions):/m);
    assert.match(workflow, /^permissions:\n  contents: read\n\n/m);
    assert.doesNotMatch(localValidation.replaceAll("secrets.GITHUB_TOKEN", ""), /secrets|id-token|configure-aws-credentials/);
    assert.match(localValidation, /persist-credentials: false/);
    assert.match(localValidation, /package-manager-cache: false/);
    for (const line of workflow.split("\n").filter(line => line.includes("uses:"))) {
        assert.match(line, /@[a-f0-9]{40} /);
    }
});

test("deployed integration uses OIDC, environment secrets, and read-only mode", () => {
    assert.match(deployedIntegration, /environment: dev/);
    assert.match(deployedIntegration, /id-token: write/);
    assert.match(deployedIntegration, /contents: read/);
    assert.match(deployedIntegration, /defaults:\n\s+run:\n\s+working-directory: backend/);
    assert.match(deployedIntegration, /aws-actions\/configure-aws-credentials@[a-f0-9]{40} # v6\.3\.0/);
    assert.match(deployedIntegration, /role-to-assume: \$\{\{ vars\.EVRENTHIA_DEV_CI_ROLE_ARN \}\}/);
    assert.match(deployedIntegration, /EVRENTHIA_TEST_EMAIL: \$\{\{ secrets\.EVRENTHIA_TEST_EMAIL \}\}/);
    assert.match(deployedIntegration, /EVRENTHIA_TEST_PASSWORD: \$\{\{ secrets\.EVRENTHIA_TEST_PASSWORD \}\}/);
    assert.match(deployedIntegration, /run: node scripts\/integration-test-dev\.mjs --read-only/);
    assert.doesNotMatch(deployedIntegrationCondition, /EVRENTHIA_DEV_CI_ROLE_ARN/);
    assert.match(deployedIntegrationCondition, /github\.event_name == 'workflow_dispatch'/);
    assert.match(deployedIntegrationCondition, /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
    assert.doesNotMatch(deployedIntegrationCondition, /pull_request/);
});

test("backend CI contains no deployment, mutating integration, or long-lived AWS credentials", () => {
    assert.doesNotMatch(workflow, /pull_request_target/);
    assert.doesNotMatch(workflow, /--full/);
    assert.doesNotMatch(workflow, /EVRENTHIA_INTEGRATION_ALLOW_DEV_MUTATION/);
    assert.doesNotMatch(workflow, /AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY/);
    assert.doesNotMatch(workflow, /arn:aws:iam::/);
    assert.doesNotMatch(workflow, /sam deploy|cloudformation (?:deploy|create-change-set|execute-change-set)/);
});
