import invalid, { type Params } from "./invalid.sql";
export const broken = (params: Params) => invalid<{id:number}>(params);
import "./conflict.sql";
import "./condition.sql";
const bad: number = "not a number";
