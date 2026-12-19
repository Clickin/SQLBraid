import choose from "./choose.sql";
import users, { type Params } from "./users.sql";
const params: Params = { team: 1, filter: false, name: "한글" };
export const query = users<{ id: number }>(params);
users({ team: 1, filter: false });
users({ team: 1, filter: true, name: "Kim" });
// @ts-expect-error The active branch needs a name.
users({ team: 1, filter: true });
// @ts-expect-error Explicit parameter types do not coerce.
users({ team: "1", filter: false });
// @ts-expect-error The flag is required.
users({ team: 1 });
// @ts-expect-error A directive condition must be boolean.
users({ ...params, filter: 1 });
// @ts-expect-error The application declares a numeric id.
const wrong: import("@sqlbraid/core").RowQuery<{ id: string }> = query;

choose({ first: true, value: null });
choose({ first: false, second: true, other: 1 });
choose({ first: false, second: false, value: "fallback" });
// @ts-expect-error The second condition is evaluated when the first is false.
choose({ first: false, value: "fallback" });
// @ts-expect-error The fallback reuses the declared type.
choose({ first: false, second: false, value: 123 });
