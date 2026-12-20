/**
 * Course Labs & WarmSchemaPool product tool module for nephis-mcp-server.
 *
 * Re-exports all backwards-compatible validators and request builders from
 * `../course-labs.js` so existing imports and offline contract tests remain
 * 100% intact while wiring Course Labs cleanly alongside Eschaton, Thanaton,
 * and Mnemon product modules.
 */

export {
  ALLOWED_FRONTEND_MODES,
  ALLOWED_GRADER_MODES,
  ALLOWED_GRANT_SCOPES,
  ALLOWED_LAB_DB_ENGINES,
  ALLOWED_LAB_PROFILES,
  buildAutofreezeRequest,
  buildCreateLabBranchRequest,
  buildFreezeLabBranchRequest,
  buildGradeLabBranchRequest,
  buildResetLabBranchRequest,
  buildSchemaPoolStatusRequest,
  buildWarmSchemaPoolRequest,
  MAX_FILES_DIFF_ENTRIES,
  MAX_FILES_DIFF_PATH_LEN,
  MAX_FILES_DIFF_TOTAL_BYTES,
  validateClientBundleRef,
  validateFilesDiff,
  validateFilesDiffPath,
  validateFrontendMode,
  validateGraderMode,
  validateLabDatabases,
  validateLabGrants,
  validateLabProfile,
  validateStarterFiles,
} from "../course-labs.js";

export type {
  CourseLabHttpRequest,
  FrontendMode,
  GraderMode,
  LabProfile,
} from "../course-labs.js";

export const COURSE_LAB_TOOL_NAMES = [
  "thanaton_create_lab_branch",
  "thanaton_reset_lab_branch",
  "thanaton_grade_lab_branch",
  "thanaton_freeze_lab_branch",
  "nephis_autofreeze",
  "mnemon_warm_schema_pool",
  "mnemon_schema_pool_status",
] as const;
