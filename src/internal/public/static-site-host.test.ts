import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import {
  extractResourceProviderManifest,
  ResourceProviderManifestSchema,
  validateResourceProvider,
} from "jive-abstract-resource-provider";
import * as providerModule from "../../index";
import { staticSiteHost } from "./static-site-host";

const { id, createdIn, listedIn, idAfter } = staticSiteHost.resourceTypes.site;

describe("static-site-host site resource", () => {
  test("parses case-insensitive owner/name ids and round-trips through createdIn and listedIn", () => {
    const parsed = id.parse("Acme/Docs.Site");
    expect(parsed).toEqual({ id: "acme/docs.site", reach: "acme", parts: { owner: "Acme", name: "Docs.Site" } });

    const created = createdIn.read({ repository: { owner: "Acme", name: "docs" } });
    expect(created).toEqual({ id: "acme/docs", reach: "acme", parts: { owner: "Acme", name: "docs" } });
    expect(createdIn.write({ repository: { owner: "x", name: "y" }, domain: "docs.example.org" }, created!)).toEqual({
      repository: { owner: "Acme", name: "docs" },
      domain: "docs.example.org",
    });

    const parent = listedIn.read({ owner: "Acme" });
    expect(parent).toMatchObject({ id: "acme", reach: "acme" });
    expect(listedIn.write({ owner: "ignored" }, parent as Exclude<typeof parent, null | "everything">)).toEqual({
      owner: "Acme",
    });
    expect(idAfter(parsed!, { domain: "docs.example.org" })).toBe("unchanged");
  });

  test("rejects unsafe or malformed ids", () => {
    for (const raw of ["", "acme", "acme/..", "acme/.", "-acme/docs", "acme/*", "acme/a/b"]) {
      expect(id.parse(raw)).toBeNull();
    }
  });
});

test("extractResourceProviderManifest and validateResourceProvider accept staticSiteHost", () => {
  const extracted = extractResourceProviderManifest({
    packageName: "jive-resource-provider-static-site-host",
    entry: providerModule,
  });
  expect(Result.isSuccess(extracted)).toBe(true);
  if (Result.isFailure(extracted)) return;

  expect(extracted.success.kind).toBe("static-site-host");
  expect(extracted.success.exportName).toBe("staticSiteHost");
  expect(extracted.success.resourceTypes.map((rt) => rt.name)).toEqual(["site"]);
  expect(extracted.success.resourceTypes[0]?.module).toBe("sites");
  expect(extracted.success.resourceTypes[0]?.idParts).toEqual(["owner", "name"]);
  expect(extracted.success.resourceTypes[0]?.permissions).toEqual(["publish", "administer"]);
  expect(extracted.success.resourceTypes[0]?.operations.map((op) => op.name)).toEqual(["publish", "publication"]);
  expect(() =>
    Schema.decodeUnknownSync(ResourceProviderManifestSchema, { onExcessProperty: "error" })(extracted.success),
  ).not.toThrow();

  const validated = validateResourceProvider({
    provider: staticSiteHost,
    exportName: "staticSiteHost",
    packageName: "jive-resource-provider-static-site-host",
  });
  expect(Result.isSuccess(validated)).toBe(true);
});
