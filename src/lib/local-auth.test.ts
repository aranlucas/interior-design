import { expect, it } from "vitest";
import { checkLocalAuth } from "./local-auth";

it("permits local sign-in only on loopback without legacy auth settings", () => {
  expect(() => checkLocalAuth("127.0.0.1", {})).not.toThrow();
  for (const host of [true, "0.0.0.0", "::", "example.com"])
    expect(() => checkLocalAuth(host, {})).toThrow(/loopback/);
  for (const name of ["AUTH_ALLOWED_EMAILS", "AUTH_ISSUER", "DEV_AUTH_BYPASS"])
    expect(() => checkLocalAuth("127.0.0.1", { [name]: "old" })).toThrow(/legacy/);
});
