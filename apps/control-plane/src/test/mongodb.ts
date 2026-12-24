import { MongoBinary } from "mongodb-memory-server";

/** The MongoDB that tests start. */
export const mongoVersion = "7.0.21";

/** Runs once, before any test file. Files run side by side, and would collide if each downloaded it. */
export default async function setup() {
  await MongoBinary.getPath({ version: mongoVersion });
}
