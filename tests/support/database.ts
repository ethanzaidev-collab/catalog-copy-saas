import { prepareDatabase } from "./test-env";

export default async function setup() {
  Object.assign(process.env, await prepareDatabase("factseam_test"));
}
