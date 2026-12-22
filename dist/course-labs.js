/**
 * Course Labs, Practical Exam Grading, Diff-Backed Autofreeze, and Mnemon Warm Schema Pool
 * validators and request builders for nephis-mcp-server.
 *
 * Pure TypeScript module (zero external dependencies) so both index.ts and offline
 * Node unit tests can import and verify validation, serialization, and error propagation.
 */
import { validateBoundedInteger, validateExecutionModeStrict, validateHttpPath, validateHttpUrl, validateIdempotencyKey, validateOptionalCommand, validateProjectIdentifier, validateRfc3339Timestamp, validateStorageKey, } from "./security-guards.js";
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const FORBIDDEN_ENCODED_PATH_RE = /%(?:2e|2f|5c|00|0a|0d)/i;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;
const FORBIDDEN_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
const PROTECTED_TOP_DIRS = new Set([".git", "node_modules", ".grader", "grader"]);
export const MAX_FILES_DIFF_ENTRIES = 500;
export const MAX_FILES_DIFF_PATH_LEN = 512;
export const MAX_FILES_DIFF_TOTAL_BYTES = 10 * 1024 * 1024; // 10 MiB
export const ALLOWED_LAB_PROFILES = [
    "browser_zero",
    "request_pooled",
    "checkpoint_lean",
    "dedicated",
];
export const ALLOWED_FRONTEND_MODES = [
    "browser_react",
    "server",
];
export const ALLOWED_GRADER_MODES = [
    "external_diff",
    "pytest",
    "playwright",
    "sql",
];
export const ALLOWED_LAB_DB_ENGINES = [
    "postgres",
    "postgresql",
    "mysql",
    "sqlite",
    "mongodb",
    "redis",
    "qdrant",
];
export const ALLOWED_GRANT_SCOPES = [
    "fork_read",
    "fork_grade",
    "grade",
    "admin",
    "*",
];
const LAB_PROFILE_SET = new Set(ALLOWED_LAB_PROFILES);
const FRONTEND_MODE_SET = new Set(ALLOWED_FRONTEND_MODES);
const GRADER_MODE_SET = new Set(ALLOWED_GRADER_MODES);
const LAB_DB_ENGINE_SET = new Set(ALLOWED_LAB_DB_ENGINES);
const GRANT_SCOPE_SET = new Set(ALLOWED_GRANT_SCOPES);
export function validateLabProfile(raw) {
    if (raw === undefined || raw === null || raw === "") {
        return { value: undefined };
    }
    if (typeof raw !== "string") {
        return {
            error: `Error: 'lab_profile' must be a string. Allowed values: ${ALLOWED_LAB_PROFILES.join(", ")}.`,
        };
    }
    const normalized = raw.trim().toLowerCase();
    if (!normalized) {
        return { value: undefined };
    }
    if (!LAB_PROFILE_SET.has(normalized)) {
        return {
            error: `Error: invalid 'lab_profile' '${raw}'. Allowed values: ${ALLOWED_LAB_PROFILES.join(", ")}.`,
        };
    }
    return { value: normalized };
}
export function validateFrontendMode(raw) {
    if (raw === undefined || raw === null || raw === "") {
        return { value: undefined };
    }
    if (typeof raw !== "string") {
        return {
            error: `Error: 'frontend_mode' must be a string. Allowed values: ${ALLOWED_FRONTEND_MODES.join(", ")}.`,
        };
    }
    const normalized = raw.trim().toLowerCase();
    if (!normalized) {
        return { value: undefined };
    }
    if (!FRONTEND_MODE_SET.has(normalized)) {
        return {
            error: `Error: invalid 'frontend_mode' '${raw}'. Allowed values: ${ALLOWED_FRONTEND_MODES.join(", ")}.`,
        };
    }
    return { value: normalized };
}
export function validateGraderMode(raw) {
    if (raw === undefined || raw === null || raw === "") {
        return { value: undefined };
    }
    if (typeof raw !== "string") {
        return {
            error: `Error: 'grader_mode' must be a string. Allowed values: ${ALLOWED_GRADER_MODES.join(", ")}.`,
        };
    }
    const normalized = raw.trim().toLowerCase();
    if (!normalized || !GRADER_MODE_SET.has(normalized)) {
        return {
            error: `Error: invalid 'grader_mode' '${raw}'. Allowed values: ${ALLOWED_GRADER_MODES.join(", ")}.`,
        };
    }
    return { value: normalized };
}
export function validateFilesDiffPath(rawPath, fieldName = "files_diff") {
    if (typeof rawPath !== "string" || rawPath.length === 0 || rawPath !== rawPath.trim()) {
        return {
            error: `Error: '${fieldName}' contains an empty or untrimmed file path.`,
        };
    }
    if (rawPath.length > MAX_FILES_DIFF_PATH_LEN) {
        return {
            error: `Error: '${fieldName}' path exceeds ${MAX_FILES_DIFF_PATH_LEN} characters.`,
        };
    }
    if (CONTROL_CHAR_RE.test(rawPath)) {
        return {
            error: `Error: '${fieldName}' path '${rawPath}' contains invalid control characters.`,
        };
    }
    if (FORBIDDEN_ENCODED_PATH_RE.test(rawPath)) {
        return {
            error: `Error: '${fieldName}' path '${rawPath}' contains forbidden URL-encoded path characters.`,
        };
    }
    if (rawPath.startsWith("/") ||
        rawPath.startsWith("~") ||
        WINDOWS_DRIVE_RE.test(rawPath) ||
        rawPath.includes("\\") ||
        rawPath.includes("//")) {
        return {
            error: `Error: '${fieldName}' path '${rawPath}' must be a clean relative path without leading '/', '~', backslashes, '//', or drive prefixes.`,
        };
    }
    const segments = rawPath.split("/");
    for (const seg of segments) {
        if (seg === "" || seg === "." || seg === "..") {
            return {
                error: `Error: '${fieldName}' path '${rawPath}' contains forbidden path traversal or dot segment ('${seg}').`,
            };
        }
        if (FORBIDDEN_PATH_SEGMENTS.has(seg.toLowerCase())) {
            return {
                error: `Error: '${fieldName}' path '${rawPath}' contains forbidden reserved segment ('${seg}').`,
            };
        }
    }
    if (PROTECTED_TOP_DIRS.has(segments[0].toLowerCase())) {
        return {
            error: `Error: '${fieldName}' path '${rawPath}' targets protected directory ('${segments[0]}').`,
        };
    }
    return { value: rawPath };
}
export function validateFilesDiff(raw, fieldName = "files_diff") {
    if (raw === undefined || raw === null) {
        return { value: undefined };
    }
    if (typeof raw !== "object" || Array.isArray(raw)) {
        return {
            error: `Error: '${fieldName}' must be an object mapping relative file paths to file content strings (or null to delete).`,
        };
    }
    const entries = Object.entries(raw);
    if (entries.length > MAX_FILES_DIFF_ENTRIES) {
        return {
            error: `Error: '${fieldName}' exceeds maximum of ${MAX_FILES_DIFF_ENTRIES} file entries.`,
        };
    }
    const clean = {};
    let totalBytes = 0;
    for (const [key, val] of entries) {
        const pathCheck = validateFilesDiffPath(key, fieldName);
        if (pathCheck.error || !pathCheck.value) {
            return { error: pathCheck.error };
        }
        if (val !== null && typeof val !== "string") {
            return {
                error: `Error: '${fieldName}["${key}"]' must be a string or null (for deletion).`,
            };
        }
        if (typeof val === "string") {
            totalBytes += Buffer.byteLength(val, "utf-8");
            if (totalBytes > MAX_FILES_DIFF_TOTAL_BYTES) {
                return {
                    error: `Error: '${fieldName}' total content size exceeds ${MAX_FILES_DIFF_TOTAL_BYTES} bytes.`,
                };
            }
        }
        clean[pathCheck.value] = val;
    }
    return { value: clean };
}
export function validateStarterFiles(raw, fieldName = "starter_files") {
    if (raw === undefined || raw === null) {
        return { value: undefined };
    }
    const checked = validateFilesDiff(raw, fieldName);
    if (checked.error) {
        return { error: checked.error };
    }
    if (!checked.value) {
        return { value: undefined };
    }
    const clean = {};
    for (const [k, v] of Object.entries(checked.value)) {
        if (typeof v !== "string") {
            return {
                error: `Error: '${fieldName}["${k}"]' must be a string (null deletions are not allowed in starter_files).`,
            };
        }
        clean[k] = v;
    }
    return { value: clean };
}
export function validateClientBundleRef(raw) {
    if (raw === undefined || raw === null || raw === "") {
        return { value: undefined };
    }
    if (typeof raw !== "string") {
        return { error: "Error: 'client_bundle_ref' must be a string." };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return { value: undefined };
    }
    if (trimmed.length > 512) {
        return { error: "Error: 'client_bundle_ref' must be 512 characters or fewer." };
    }
    if (CONTROL_CHAR_RE.test(trimmed) || trimmed.includes("..") || trimmed.includes("\\")) {
        return {
            error: "Error: 'client_bundle_ref' contains forbidden control characters, '..', or backslashes.",
        };
    }
    return { value: trimmed };
}
export function validateLabDatabases(raw) {
    if (raw === undefined || raw === null) {
        return { value: undefined };
    }
    if (!Array.isArray(raw)) {
        return {
            error: "Error: 'databases' must be an array of engine names or database config objects.",
        };
    }
    if (raw.length > 16) {
        return { error: "Error: 'databases' cannot exceed 16 entries." };
    }
    for (let i = 0; i < raw.length; i++) {
        const item = raw[i];
        if (typeof item === "string") {
            const eng = item.trim().toLowerCase();
            if (!LAB_DB_ENGINE_SET.has(eng)) {
                return {
                    error: `Error: invalid database engine '${item}' at databases[${i}]. Allowed: ${ALLOWED_LAB_DB_ENGINES.join(", ")}.`,
                };
            }
        }
        else if (item && typeof item === "object" && !Array.isArray(item)) {
            const obj = item;
            if (obj.engine !== undefined) {
                if (typeof obj.engine !== "string" || !LAB_DB_ENGINE_SET.has(obj.engine.trim().toLowerCase())) {
                    return {
                        error: `Error: invalid database engine '${String(obj.engine)}' at databases[${i}].engine. Allowed: ${ALLOWED_LAB_DB_ENGINES.join(", ")}.`,
                    };
                }
            }
        }
        else {
            return {
                error: `Error: databases[${i}] must be a supported engine string or config object.`,
            };
        }
    }
    return { value: raw };
}
export function validateLabGrants(raw) {
    if (raw === undefined || raw === null) {
        return { value: undefined };
    }
    if (!Array.isArray(raw)) {
        return {
            error: "Error: 'grants' must be an array of grant scopes or grant objects.",
        };
    }
    if (raw.length > 64) {
        return { error: "Error: 'grants' cannot exceed 64 entries." };
    }
    for (let i = 0; i < raw.length; i++) {
        const item = raw[i];
        if (typeof item === "string") {
            const scope = item.trim().toLowerCase();
            if (!GRANT_SCOPE_SET.has(scope)) {
                return {
                    error: `Error: invalid grant scope '${item}' at grants[${i}]. Allowed: ${ALLOWED_GRANT_SCOPES.join(", ")}.`,
                };
            }
        }
        else if (item && typeof item === "object" && !Array.isArray(item)) {
            const obj = item;
            if (obj.scope !== undefined) {
                if (typeof obj.scope !== "string" || !GRANT_SCOPE_SET.has(obj.scope.trim().toLowerCase())) {
                    return {
                        error: `Error: invalid grant scope '${String(obj.scope)}' at grants[${i}].scope. Allowed: ${ALLOWED_GRANT_SCOPES.join(", ")}.`,
                    };
                }
            }
        }
        else {
            return {
                error: `Error: grants[${i}] must be a grant scope string or grant object.`,
            };
        }
    }
    return { value: raw };
}
function validateOptionalReason(raw) {
    if (raw === undefined || raw === null || raw === "") {
        return { value: undefined };
    }
    if (typeof raw !== "string") {
        return { error: "Error: 'reason' must be a string." };
    }
    const trimmed = raw.trim();
    if (!trimmed)
        return { value: undefined };
    if (trimmed.length > 256 || CONTROL_CHAR_RE.test(trimmed)) {
        return { error: "Error: 'reason' must be <= 256 characters with no control characters." };
    }
    return { value: trimmed };
}
function validateOptionalIsolationMode(raw) {
    if (raw === undefined || raw === null || raw === "") {
        return { value: undefined };
    }
    if (typeof raw !== "string") {
        return { error: "Error: 'isolation_mode' must be 'logical' or 'process'." };
    }
    const normalized = raw.trim().toLowerCase();
    if (!normalized)
        return { value: undefined };
    if (normalized === "logical" || normalized === "database") {
        return { value: "logical" };
    }
    if (normalized === "process") {
        return { value: "process" };
    }
    return {
        error: `Error: invalid 'isolation_mode' '${raw}'. Allowed values: 'logical' or 'process'.`,
    };
}
export function validateStudentWritablePaths(raw) {
    if (raw === undefined || raw === null) {
        return { value: undefined };
    }
    if (!Array.isArray(raw)) {
        return { error: "Error: 'student_writable_paths' must be an array of clean relative paths." };
    }
    if (raw.length > 128) {
        return { error: "Error: 'student_writable_paths' cannot exceed 128 entries." };
    }
    const clean = [];
    for (let i = 0; i < raw.length; i++) {
        const item = raw[i];
        if (typeof item !== "string") {
            return { error: `Error: student_writable_paths[${i}] must be a string.` };
        }
        const trimmed = item.trim();
        const check = validateFilesDiffPath(trimmed.replace(/\/+$/, ""), "student_writable_paths");
        if (check.error) {
            return { error: check.error };
        }
        clean.push(trimmed);
    }
    return { value: clean };
}
export function validateHttpAssertions(raw) {
    if (raw === undefined || raw === null) {
        return { value: undefined };
    }
    if (!Array.isArray(raw)) {
        return { error: "Error: 'http_assertions' must be an array of HTTP assertion objects." };
    }
    if (raw.length > 64) {
        return { error: "Error: 'http_assertions' cannot exceed 64 entries." };
    }
    const clean = [];
    for (let i = 0; i < raw.length; i++) {
        const item = raw[i];
        if (!item || typeof item !== "object" || Array.isArray(item)) {
            return { error: `Error: http_assertions[${i}] must be an object.` };
        }
        const obj = item;
        if (obj.path !== undefined && obj.path !== "") {
            const pCheck = validateHttpPath(obj.path, `http_assertions[${i}].path`);
            if (pCheck.error)
                return { error: pCheck.error };
        }
        if (obj.expect_status !== undefined && obj.expect_status !== null) {
            const stCheck = validateBoundedInteger(obj.expect_status, `http_assertions[${i}].expect_status`, 100, 599);
            if (stCheck.error)
                return { error: stCheck.error };
        }
        clean.push(obj);
    }
    return { value: clean };
}
export function validateSqlAssertions(raw) {
    if (raw === undefined || raw === null) {
        return { value: undefined };
    }
    if (!Array.isArray(raw)) {
        return { error: "Error: 'sql_assertions' must be an array of SQL assertion objects." };
    }
    if (raw.length > 64) {
        return { error: "Error: 'sql_assertions' cannot exceed 64 entries." };
    }
    const clean = [];
    for (let i = 0; i < raw.length; i++) {
        const item = raw[i];
        if (!item || typeof item !== "object" || Array.isArray(item)) {
            return { error: `Error: sql_assertions[${i}] must be an object.` };
        }
        const obj = item;
        if (typeof obj.query !== "string" || !obj.query.trim()) {
            return { error: `Error: sql_assertions[${i}].query must be a non-empty SQL string.` };
        }
        if (obj.engine !== undefined && obj.engine !== null && obj.engine !== "") {
            if (typeof obj.engine !== "string" || !LAB_DB_ENGINE_SET.has(obj.engine.trim().toLowerCase())) {
                return { error: `Error: invalid sql_assertions[${i}].engine '${String(obj.engine)}'.` };
            }
        }
        clean.push(obj);
    }
    return { value: clean };
}
export function validateOptionalSqlText(raw, fieldName) {
    if (raw === undefined || raw === null || raw === "") {
        return { value: undefined };
    }
    if (typeof raw !== "string") {
        return { error: `Error: '${fieldName}' must be a SQL string.` };
    }
    const trimmed = raw.trim();
    if (!trimmed)
        return { value: undefined };
    if (Buffer.byteLength(trimmed, "utf-8") > 2 * 1024 * 1024) {
        return { error: `Error: '${fieldName}' exceeds 2 MiB limit.` };
    }
    return { value: trimmed };
}
export function buildCreateLabBranchRequest(args) {
    const labIdCheck = validateProjectIdentifier(args.lab_id, "lab_id");
    if (labIdCheck.error || !labIdCheck.value) {
        return { error: labIdCheck.error };
    }
    const rawBranch = args.branch_name ?? args.branch ?? args.name;
    let branchName;
    if (rawBranch !== undefined && rawBranch !== null && rawBranch !== "") {
        const branchCheck = validateProjectIdentifier(rawBranch, "branch_name");
        if (branchCheck.error)
            return { error: branchCheck.error };
        branchName = branchCheck.value;
    }
    const profileCheck = validateLabProfile(args.lab_profile);
    if (profileCheck.error)
        return { error: profileCheck.error };
    const isoCheck = validateOptionalIsolationMode(args.isolation_mode);
    if (isoCheck.error)
        return { error: isoCheck.error };
    const dbsCheck = validateLabDatabases(args.databases);
    if (dbsCheck.error)
        return { error: dbsCheck.error };
    const grantsCheck = validateLabGrants(args.grants);
    if (grantsCheck.error)
        return { error: grantsCheck.error };
    const diffCheck = validateFilesDiff(args.files_diff, "files_diff");
    if (diffCheck.error)
        return { error: diffCheck.error };
    const starterCheck = validateStarterFiles(args.starter_files, "starter_files");
    if (starterCheck.error)
        return { error: starterCheck.error };
    const execCheck = validateExecutionModeStrict(args.execution_mode);
    if (execCheck.error)
        return { error: execCheck.error };
    const initCmdCheck = validateOptionalCommand(args.init_command, "init_command");
    if (initCmdCheck.error)
        return { error: initCmdCheck.error };
    const startCmdCheck = validateOptionalCommand(args.start_command, "start_command");
    if (startCmdCheck.error)
        return { error: startCmdCheck.error };
    const gradeCmdCheck = validateOptionalCommand(args.grade_command, "grade_command");
    if (gradeCmdCheck.error)
        return { error: gradeCmdCheck.error };
    const httpPathCheck = validateHttpPath(args.http_path, "http_path");
    if (httpPathCheck.error)
        return { error: httpPathCheck.error };
    const httpAssertCheck = validateHttpAssertions(args.http_assertions);
    if (httpAssertCheck.error)
        return { error: httpAssertCheck.error };
    const sqlAssertCheck = validateSqlAssertions(args.sql_assertions);
    if (sqlAssertCheck.error)
        return { error: sqlAssertCheck.error };
    const writableCheck = validateStudentWritablePaths(args.student_writable_paths);
    if (writableCheck.error)
        return { error: writableCheck.error };
    const seedSqlCheck = validateOptionalSqlText(args.seed_sql, "seed_sql");
    if (seedSqlCheck.error)
        return { error: seedSqlCheck.error };
    const seedMysqlCheck = validateOptionalSqlText(args.seed_mysql_sql ?? args.seed_sql_mysql, "seed_mysql_sql");
    if (seedMysqlCheck.error)
        return { error: seedMysqlCheck.error };
    const storageKeyCheck = validateStorageKey(args.starter_archive_storage_key ?? args.storage_key, "starter_archive_storage_key");
    if (storageKeyCheck.error)
        return { error: storageKeyCheck.error };
    if (args.auto_start !== undefined && typeof args.auto_start !== "boolean") {
        return { error: "Error: 'auto_start' must be a boolean." };
    }
    const idleCheck = validateBoundedInteger(args.idle_freeze_seconds, "idle_freeze_seconds", 0, 86400);
    if (idleCheck.error)
        return { error: idleCheck.error };
    const ttlCheck = validateBoundedInteger(args.ttl_seconds, "ttl_seconds", 60, 2592000);
    if (ttlCheck.error)
        return { error: ttlCheck.error };
    const expiresCheck = validateRfc3339Timestamp(args.expires_at, "expires_at");
    if (expiresCheck.error)
        return { error: expiresCheck.error };
    const idemCheck = validateIdempotencyKey(args.idempotency_key);
    if (idemCheck.error)
        return { error: idemCheck.error };
    if (args.env !== undefined && (typeof args.env !== "object" || args.env === null || Array.isArray(args.env))) {
        return { error: "Error: 'env' must be a key-value object of environment variables." };
    }
    const body = {};
    if (branchName !== undefined) {
        body.branch_name = branchName;
        body.name = branchName;
    }
    if (args.execution_mode !== undefined && args.execution_mode !== "")
        body.execution_mode = execCheck.value;
    if (profileCheck.value !== undefined)
        body.lab_profile = profileCheck.value;
    if (isoCheck.value !== undefined)
        body.isolation_mode = isoCheck.value;
    if (dbsCheck.value !== undefined)
        body.databases = dbsCheck.value;
    if (grantsCheck.value !== undefined)
        body.grants = grantsCheck.value;
    if (diffCheck.value !== undefined)
        body.files_diff = diffCheck.value;
    if (starterCheck.value !== undefined)
        body.starter_files = starterCheck.value;
    if (initCmdCheck.value !== undefined)
        body.init_command = initCmdCheck.value;
    if (startCmdCheck.value !== undefined)
        body.start_command = startCmdCheck.value;
    if (gradeCmdCheck.value !== undefined)
        body.grade_command = gradeCmdCheck.value;
    if (httpPathCheck.value !== undefined)
        body.http_path = httpPathCheck.value;
    if (httpAssertCheck.value !== undefined)
        body.http_assertions = httpAssertCheck.value;
    if (sqlAssertCheck.value !== undefined)
        body.sql_assertions = sqlAssertCheck.value;
    if (writableCheck.value !== undefined)
        body.student_writable_paths = writableCheck.value;
    if (seedSqlCheck.value !== undefined)
        body.seed_sql = seedSqlCheck.value;
    if (seedMysqlCheck.value !== undefined)
        body.seed_mysql_sql = seedMysqlCheck.value;
    if (storageKeyCheck.value !== undefined)
        body.starter_archive_storage_key = storageKeyCheck.value;
    if (args.auto_start !== undefined)
        body.auto_start = args.auto_start;
    // Omit idle_freeze_seconds when omitted or 0 so backend resolves 30s/60s/180s by org tier
    if (idleCheck.value !== undefined && idleCheck.value > 0) {
        body.idle_freeze_seconds = idleCheck.value;
    }
    if (ttlCheck.value !== undefined)
        body.ttl_seconds = ttlCheck.value;
    if (expiresCheck.value !== undefined)
        body.expires_at = expiresCheck.value;
    if (args.env !== undefined)
        body.env = args.env;
    const headers = {};
    if (idemCheck.value)
        headers["Idempotency-Key"] = idemCheck.value;
    return {
        request: {
            service: "thanaton",
            method: "POST",
            endpoint: `/api/v1/labs/${encodeURIComponent(labIdCheck.value)}/branches`,
            headers,
            body,
        },
    };
}
export function buildResetLabBranchRequest(args) {
    const labIdCheck = validateProjectIdentifier(args.lab_id, "lab_id");
    if (labIdCheck.error || !labIdCheck.value) {
        return { error: labIdCheck.error };
    }
    const branchCheck = validateProjectIdentifier(args.branch ?? args.branch_id ?? args.branch_name, "branch");
    if (branchCheck.error || !branchCheck.value) {
        return { error: branchCheck.error };
    }
    const diffCheck = validateFilesDiff(args.files_diff, "files_diff");
    if (diffCheck.error)
        return { error: diffCheck.error };
    const idemCheck = validateIdempotencyKey(args.idempotency_key);
    if (idemCheck.error)
        return { error: idemCheck.error };
    if (args.reset_databases !== undefined && typeof args.reset_databases !== "boolean") {
        return { error: "Error: 'reset_databases' must be a boolean." };
    }
    const body = {};
    if (args.reset_databases !== undefined)
        body.reset_databases = args.reset_databases;
    if (diffCheck.value !== undefined)
        body.files_diff = diffCheck.value;
    const headers = {};
    if (idemCheck.value)
        headers["Idempotency-Key"] = idemCheck.value;
    return {
        request: {
            service: "thanaton",
            method: "POST",
            endpoint: `/api/v1/labs/${encodeURIComponent(labIdCheck.value)}/branches/${encodeURIComponent(branchCheck.value)}/reset`,
            headers,
            body,
        },
    };
}
export function buildGradeLabBranchRequest(args) {
    const labIdCheck = validateProjectIdentifier(args.lab_id, "lab_id");
    if (labIdCheck.error || !labIdCheck.value) {
        return { error: labIdCheck.error };
    }
    const branchCheck = validateProjectIdentifier(args.branch ?? args.branch_id ?? args.branch_name, "branch");
    if (branchCheck.error || !branchCheck.value) {
        return { error: branchCheck.error };
    }
    const diffCheck = validateFilesDiff(args.files_diff, "files_diff");
    if (diffCheck.error)
        return { error: diffCheck.error };
    const frontendCheck = validateFrontendMode(args.frontend_mode);
    if (frontendCheck.error)
        return { error: frontendCheck.error };
    const graderCheck = validateGraderMode(args.grader_mode);
    if (graderCheck.error)
        return { error: graderCheck.error };
    const graderMode = graderCheck.value;
    const bundleCheck = validateClientBundleRef(args.client_bundle_ref);
    if (bundleCheck.error)
        return { error: bundleCheck.error };
    const webhookCheck = validateHttpUrl(args.webhook_url, "webhook_url");
    if (webhookCheck.error)
        return { error: webhookCheck.error };
    const rawTimeout = args.timeout_sec ?? args.timeout_seconds;
    const timeoutCheck = validateBoundedInteger(rawTimeout, "timeout_seconds", 1, 600);
    if (timeoutCheck.error)
        return { error: timeoutCheck.error };
    const cmdCheck = validateOptionalCommand(args.command ?? args.grade_command, "command");
    if (cmdCheck.error)
        return { error: cmdCheck.error };
    const httpPathCheck = validateHttpPath(args.http_path, "http_path");
    if (httpPathCheck.error)
        return { error: httpPathCheck.error };
    const expectStatusCheck = validateBoundedInteger(args.expect_status, "expect_status", 100, 599);
    if (expectStatusCheck.error)
        return { error: expectStatusCheck.error };
    const httpAssertCheck = validateHttpAssertions(args.http_assertions);
    if (httpAssertCheck.error)
        return { error: httpAssertCheck.error };
    const sqlAssertCheck = validateSqlAssertions(args.sql_assertions);
    if (sqlAssertCheck.error)
        return { error: sqlAssertCheck.error };
    let serviceRole;
    if (args.service_role !== undefined && args.service_role !== null && args.service_role !== "") {
        const roleCheck = validateProjectIdentifier(args.service_role, "service_role");
        if (roleCheck.error)
            return { error: roleCheck.error };
        serviceRole = roleCheck.value;
    }
    let gradeProfile;
    if (args.profile !== undefined && args.profile !== null && args.profile !== "") {
        const gpCheck = validateLabProfile(args.profile);
        if (gpCheck.error)
            return { error: gpCheck.error };
        gradeProfile = gpCheck.value;
    }
    if (args.async !== undefined && typeof args.async !== "boolean") {
        return { error: "Error: 'async' must be a boolean." };
    }
    let modeStr;
    if (args.mode !== undefined && args.mode !== null && args.mode !== "") {
        if (typeof args.mode !== "string") {
            return { error: "Error: 'mode' must be a string." };
        }
        const m = args.mode.trim().toLowerCase();
        if (m && !["command", "http", "sql", "hybrid", "playwright", "pytest", "external_diff"].includes(m)) {
            return { error: `Error: invalid 'mode' '${args.mode}'.` };
        }
        if (m)
            modeStr = m;
    }
    const idemCheck = validateIdempotencyKey(args.idempotency_key);
    if (idemCheck.error)
        return { error: idemCheck.error };
    const body = {};
    if (serviceRole !== undefined)
        body.service_role = serviceRole;
    if (diffCheck.value !== undefined)
        body.files_diff = diffCheck.value;
    if (frontendCheck.value !== undefined)
        body.frontend_mode = frontendCheck.value;
    if (graderMode !== undefined)
        body.grader_mode = graderMode;
    if (gradeProfile !== undefined)
        body.profile = gradeProfile;
    if (bundleCheck.value !== undefined)
        body.client_bundle_ref = bundleCheck.value;
    if (webhookCheck.value !== undefined)
        body.webhook_url = webhookCheck.value;
    if (args.async !== undefined)
        body.async = args.async;
    if (modeStr !== undefined)
        body.mode = modeStr;
    if (cmdCheck.value !== undefined)
        body.command = cmdCheck.value;
    if (httpPathCheck.value !== undefined)
        body.http_path = httpPathCheck.value;
    if (expectStatusCheck.value !== undefined)
        body.expect_status = expectStatusCheck.value;
    if (httpAssertCheck.value !== undefined)
        body.http_assertions = httpAssertCheck.value;
    if (sqlAssertCheck.value !== undefined)
        body.sql_assertions = sqlAssertCheck.value;
    if (timeoutCheck.value !== undefined) {
        body.timeout_sec = timeoutCheck.value;
        body.timeout_seconds = timeoutCheck.value;
    }
    const headers = {};
    if (idemCheck.value)
        headers["Idempotency-Key"] = idemCheck.value;
    return {
        request: {
            service: "thanaton",
            method: "POST",
            endpoint: `/api/v1/labs/${encodeURIComponent(labIdCheck.value)}/branches/${encodeURIComponent(branchCheck.value)}/grade`,
            headers,
            body,
        },
    };
}
export function buildFreezeLabBranchRequest(args) {
    const labIdCheck = validateProjectIdentifier(args.lab_id, "lab_id");
    if (labIdCheck.error || !labIdCheck.value) {
        return { error: labIdCheck.error };
    }
    const branchCheck = validateProjectIdentifier(args.branch ?? args.branch_id ?? args.branch_name, "branch");
    if (branchCheck.error || !branchCheck.value) {
        return { error: branchCheck.error };
    }
    const diffCheck = validateFilesDiff(args.files_diff, "files_diff");
    if (diffCheck.error)
        return { error: diffCheck.error };
    const reasonCheck = validateOptionalReason(args.reason);
    if (reasonCheck.error)
        return { error: reasonCheck.error };
    const idemCheck = validateIdempotencyKey(args.idempotency_key);
    if (idemCheck.error)
        return { error: idemCheck.error };
    if (args.preserve_db !== undefined && typeof args.preserve_db !== "boolean") {
        return { error: "Error: 'preserve_db' must be a boolean." };
    }
    const body = {};
    if (diffCheck.value !== undefined)
        body.files_diff = diffCheck.value;
    if (args.preserve_db !== undefined)
        body.preserve_db = args.preserve_db;
    if (reasonCheck.value !== undefined)
        body.reason = reasonCheck.value;
    const headers = {};
    if (idemCheck.value)
        headers["Idempotency-Key"] = idemCheck.value;
    return {
        request: {
            service: "thanaton",
            method: "POST",
            endpoint: `/api/v1/labs/${encodeURIComponent(labIdCheck.value)}/branches/${encodeURIComponent(branchCheck.value)}/freeze`,
            headers,
            body,
        },
    };
}
export function buildAutofreezeRequest(args) {
    const hasLabId = args.lab_id !== undefined && args.lab_id !== null && String(args.lab_id).trim() !== "";
    const hasSandboxId = args.sandbox_id !== undefined && args.sandbox_id !== null && String(args.sandbox_id).trim() !== "";
    const profileCheck = validateLabProfile(args.lab_profile);
    if (profileCheck.error)
        return { error: profileCheck.error };
    const diffCheck = validateFilesDiff(args.files_diff, "files_diff");
    if (diffCheck.error)
        return { error: diffCheck.error };
    const idleCheck = validateBoundedInteger(args.idle_freeze_seconds, "idle_freeze_seconds", 0, 86400);
    if (idleCheck.error)
        return { error: idleCheck.error };
    const reasonCheck = validateOptionalReason(args.reason);
    if (reasonCheck.error)
        return { error: reasonCheck.error };
    const idemCheck = validateIdempotencyKey(args.idempotency_key);
    if (idemCheck.error)
        return { error: idemCheck.error };
    if (args.dry_run !== undefined && typeof args.dry_run !== "boolean") {
        return { error: "Error: 'dry_run' must be a boolean." };
    }
    const body = {};
    if (profileCheck.value !== undefined)
        body.lab_profile = profileCheck.value;
    if (diffCheck.value !== undefined)
        body.files_diff = diffCheck.value;
    if (idleCheck.value !== undefined)
        body.idle_freeze_seconds = idleCheck.value;
    if (args.dry_run !== undefined)
        body.dry_run = args.dry_run;
    if (reasonCheck.value !== undefined)
        body.reason = reasonCheck.value;
    const headers = {};
    if (idemCheck.value)
        headers["Idempotency-Key"] = idemCheck.value;
    if (hasLabId) {
        const labIdCheck = validateProjectIdentifier(args.lab_id, "lab_id");
        if (labIdCheck.error || !labIdCheck.value)
            return { error: labIdCheck.error };
        const branchCheck = validateProjectIdentifier(args.branch ?? args.branch_id ?? args.branch_name, "branch");
        if (branchCheck.error || !branchCheck.value)
            return { error: branchCheck.error };
        return {
            request: {
                service: "thanaton",
                method: "POST",
                endpoint: `/api/v1/labs/${encodeURIComponent(labIdCheck.value)}/branches/${encodeURIComponent(branchCheck.value)}/autofreeze`,
                headers,
                body,
            },
        };
    }
    if (hasSandboxId) {
        const sbCheck = validateProjectIdentifier(args.sandbox_id, "sandbox_id");
        if (sbCheck.error || !sbCheck.value)
            return { error: sbCheck.error };
        return {
            request: {
                service: "thanaton",
                method: "POST",
                endpoint: `/api/v1/sandboxes/${encodeURIComponent(sbCheck.value)}/autofreeze`,
                headers,
                body,
            },
        };
    }
    return {
        request: {
            service: "gateway",
            method: "POST",
            endpoint: "/v1/autofreeze",
            headers,
            body,
        },
    };
}
export function buildWarmSchemaPoolRequest(args) {
    const projectCheck = validateProjectIdentifier(args.project_id, "project_id");
    if (projectCheck.error || !projectCheck.value) {
        return { error: projectCheck.error };
    }
    const rawTargetSize = args.target_size ?? args.count ?? args.pool_size;
    const sizeCheck = validateBoundedInteger(rawTargetSize, "target_size", 1, 500);
    if (sizeCheck.error)
        return { error: sizeCheck.error };
    const ttlCheck = validateBoundedInteger(args.ttl_seconds, "ttl_seconds", 60, 86400);
    if (ttlCheck.error)
        return { error: ttlCheck.error };
    let parentBranch;
    if (args.parent_branch !== undefined && args.parent_branch !== null && args.parent_branch !== "") {
        const pbCheck = validateProjectIdentifier(args.parent_branch, "parent_branch");
        if (pbCheck.error)
            return { error: pbCheck.error };
        parentBranch = pbCheck.value;
    }
    let engine;
    if (args.engine !== undefined && args.engine !== null && args.engine !== "") {
        if (typeof args.engine !== "string" || !LAB_DB_ENGINE_SET.has(args.engine.trim().toLowerCase())) {
            return {
                error: `Error: invalid 'engine' '${String(args.engine)}'. Allowed: ${ALLOWED_LAB_DB_ENGINES.join(", ")}.`,
            };
        }
        engine = args.engine.trim().toLowerCase();
    }
    const idemCheck = validateIdempotencyKey(args.idempotency_key);
    if (idemCheck.error)
        return { error: idemCheck.error };
    const body = {};
    if (sizeCheck.value !== undefined)
        body.target_size = sizeCheck.value;
    if (parentBranch !== undefined)
        body.parent_branch = parentBranch;
    if (ttlCheck.value !== undefined)
        body.ttl_seconds = ttlCheck.value;
    if (engine !== undefined)
        body.engine = engine;
    const headers = {};
    if (idemCheck.value)
        headers["Idempotency-Key"] = idemCheck.value;
    return {
        request: {
            service: "mnemon",
            method: "POST",
            endpoint: `/v1/projects/${encodeURIComponent(projectCheck.value)}/schema-pool/warm`,
            headers,
            body,
        },
    };
}
export function buildSchemaPoolStatusRequest(args) {
    const projectCheck = validateProjectIdentifier(args.project_id, "project_id");
    if (projectCheck.error || !projectCheck.value) {
        return { error: projectCheck.error };
    }
    return {
        request: {
            service: "mnemon",
            method: "GET",
            endpoint: `/v1/projects/${encodeURIComponent(projectCheck.value)}/schema-pool`,
            headers: {},
        },
    };
}
