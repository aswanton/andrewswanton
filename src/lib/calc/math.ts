import { all, create } from "mathjs";

/** One shared mathjs instance: plain JS numbers, with units. */
export const math = create(all, { number: "number", precision: 14 });
