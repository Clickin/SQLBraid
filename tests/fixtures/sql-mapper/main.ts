import users, { type Params } from "./users.sql";
const params: Params = { team: 1, filter: false, name: "한글" };
export const query = users<{ id: number }>(params);
// @ts-expect-error All named parameters are required.
users({ team: 1 });
// @ts-expect-error A directive condition must be boolean.
users({ ...params, filter: 1 });
// @ts-expect-error The application declares a numeric id.
const wrong: import("@sqlbraid/core").RowQuery<{ id: string }> = query;
