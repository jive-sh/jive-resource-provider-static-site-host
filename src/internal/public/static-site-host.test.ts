import { describe, expect, test } from "bun:test";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { v, type Infer } from "convex/values";
import { Array as Arr, Option, Result, Schema } from "effect";
import {
  caller,
  ensuredOf,
  extractResourceProviderManifest,
  isSafeId,
  missing,
  refused,
  ResourceProviderManifestSchema,
  serializePropertyValidators,
  serializeSetup,
  serializeValidator,
  setupArgValidators,
  validateResourceProvider,
  type OperationDefinition,
  type ResourceRefOf,
} from "jive-abstract-resource-provider";
import * as providerModule from "../../index";
import { siteFileLimits, staticSiteHost, type StaticSiteHostComponentApi } from "./static-site-host";

const { site } = staticSiteHost.resourceTypes;
const { id, createdIn, listedIn, idAfterChanges } = site;

type SiteSetupFn = StaticSiteHostComponentApi["sites"]["setup"];
type SiteSetupArgs = FunctionArgs<SiteSetupFn>;
type SiteSetupReturn = FunctionReturnType<SiteSetupFn>;

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type IsAssignable<From, To> = [From] extends [To] ? true : false;
type Assert<T extends true> = T;

const expectedDomainArg = v.optional(v.union(v.string(), v.null()));
const expectedSetupReturn = ensuredOf(site.resource);

type SiteSetupTypeChecks = [
  Assert<Equal<keyof SiteSetupArgs, "connection" | "caller" | "id" | "repository" | "domain">>,
  Assert<Equal<SiteSetupArgs["connection"], string>>,
  Assert<Equal<SiteSetupArgs["caller"], Infer<typeof caller>>>,
  Assert<Equal<SiteSetupArgs["id"], string>>,
  Assert<Equal<SiteSetupArgs["repository"], ResourceRefOf<"git-host", "repository">>>,
  Assert<Equal<IsAssignable<Record<string, never>, Pick<SiteSetupArgs, "repository">>, false>>,
  Assert<Equal<IsAssignable<Record<string, never>, Pick<SiteSetupArgs, "domain">>, true>>,
  Assert<Equal<SiteSetupArgs["domain"], Infer<typeof expectedDomainArg>>>,
  Assert<
    Equal<IsAssignable<{ readonly provider: "package-registry"; readonly resourceType: "repository"; readonly id: string }, SiteSetupArgs["repository"]>, false>
  >,
  Assert<
    Equal<IsAssignable<{ readonly provider: "git-host"; readonly resourceType: "organization"; readonly id: string }, SiteSetupArgs["repository"]>, false>
  >,
  Assert<Equal<IsAssignable<number, SiteSetupArgs["domain"]>, false>>,
  Assert<Equal<SiteSetupReturn, Infer<typeof expectedSetupReturn>>>,
  Assert<Equal<SiteSetupReturn["status"], "ready" | "inProgress" | "personNeeded" | "passkeyApproval" | "refused">>,
  Assert<Equal<Extract<SiteSetupReturn, { readonly status: "ready" }>["resource"], Infer<typeof site.resource>>>,
];

describe("static-site-host site resource", () => {
  test("parses case-insensitive owner/name ids and round-trips through createdIn and listedIn", () => {
    const expected = { id: "acme/docs.site", reach: "acme", parts: { owner: "Acme", name: "Docs.Site" } };
    const maybeParsed = id.parseId("Acme/Docs.Site");
    expect(maybeParsed).toEqual(Option.some(expected));
    expect(id.fromParts(expected.parts)).toEqual(Option.some(expected));
    expect(Option.isSome(maybeParsed) && isSafeId(maybeParsed.value)).toBe(true);

    const maybeCreated = createdIn.readId({ repository: { owner: "Acme", name: "docs" } });
    expect(maybeCreated).toEqual(Option.some({ id: "acme/docs", reach: "acme", parts: { owner: "Acme", name: "docs" } }));
    expect(Option.map(maybeCreated, (created) => createdIn.write({ repository: { owner: "x", name: "y" }, domain: "docs.example.org" }, created))).toEqual(
      Option.some({
        repository: { owner: "Acme", name: "docs" },
        domain: "docs.example.org",
      }),
    );

    expect(listedIn).not.toBe("everything");
    if (listedIn !== "everything") {
      const maybeParent = listedIn.readId({ owner: "Acme" });
      expect(maybeParent).toEqual(Option.some({ id: "acme", reach: "acme", parts: { owner: "Acme" } }));
      expect(Option.map(maybeParent, (parent) => listedIn.write({ owner: "ignored" }, parent))).toEqual(Option.some({ owner: "Acme" }));
      expect(listedIn.readId({ owner: "acme/docs" })).toEqual(Option.none());
    }

    expect(Option.map(maybeParsed, (parsed) => idAfterChanges(parsed, { domain: "docs.example.org" }))).toEqual(Option.some("unchanged"));
    expect(createdIn.readId({ repository: { owner: "acme", name: ".." } })).toEqual(Option.none());
  });

  test.each([
    { raw: "" },
    { raw: "acme" },
    { raw: "acme/.." },
    { raw: "acme/." },
    { raw: "-acme/docs" },
    { raw: "acme/*" },
    { raw: "acme/a/b" },
    { raw: "acme/a?b" },
    { raw: "acme/a#b" },
    { raw: "acme/a b" },
  ])("rejects unsafe or malformed id $raw", ({ raw }) => {
    expect(id.parseId(raw)).toEqual(Option.none());
  });
});

describe("static-site-host site.setup", () => {
  test("declares cross-resource setup contract, arg validators, and serialization", () => {
    expect(Option.isSome(site.setup)).toBe(true);
    if (Option.isNone(site.setup)) return;
    const setup = site.setup.value;

    expect(setup.requires).toBe("administer");
    expect(setup.authorizeOn).toBe("resource");
    expect(setup.resourceArguments).toEqual([{ argument: "repository", provider: "git-host", resourceType: "repository", optional: false }]);

    const serializedArgs = serializePropertyValidators(setupArgValidators(setup), "site.setup.args");
    expect(Result.isSuccess(serializedArgs)).toBe(true);
    if (Result.isFailure(serializedArgs)) return;
    expect(serializedArgs.success).toEqual({
      repository: {
        optional: false,
        fieldType: {
          type: "object",
          value: {
            provider: { optional: false, fieldType: { type: "literal", value: "git-host" } },
            resourceType: { optional: false, fieldType: { type: "literal", value: "repository" } },
            id: { optional: false, fieldType: { type: "string" } },
            system: { optional: true, fieldType: { type: "string" } },
            parts: {
              optional: true,
              fieldType: {
                type: "record",
                keys: { type: "string" },
                values: { optional: false, fieldType: { type: "string" } },
              },
            },
            immutableId: { optional: true, fieldType: { type: "string" } },
          },
        },
      },
      domain: {
        optional: true,
        fieldType: {
          type: "union",
          value: [{ type: "string" }, { type: "null" }],
        },
      },
    });

    const serialized = serializeSetup(setup, "site.setup");
    expect(Result.isSuccess(serialized)).toBe(true);
    if (Result.isFailure(serialized)) return;
    expect(serialized.success.requires).toBe("administer");
    expect(serialized.success.authorizeAt).toEqual(Option.none());
    expect(serialized.success.resourceArguments).toEqual([{ argument: "repository", provider: "git-host", resourceType: "repository", optional: false }]);
    expect(serializePropertyValidators({ domain: expectedDomainArg }, "site.setup.args")).toEqual(Result.succeed({ ...serialized.success.args }));
    expect(serializeValidator(expectedSetupReturn, "site.setup.returns")).toEqual(Result.succeed(serialized.success.returns));
  });

  test("types StaticSiteHostComponentApi['sites']['setup'] args and return union", () => {
    const typeChecks: SiteSetupTypeChecks = [true, true, true, true, true, true, true, true, true, true, true, true, true, true];
    const minimalArgs: SiteSetupArgs = {
      connection: "conn_1",
      caller: { holder: "deploy:acme/docs", organization: "acme" },
      id: "acme/docs",
      repository: { provider: "git-host", resourceType: "repository", id: "acme/docs" },
    };
    const withDomainArgs: SiteSetupArgs = {
      ...minimalArgs,
      repository: {
        provider: "git-host",
        resourceType: "repository",
        id: "acme/docs",
        system: "host-a",
        parts: { owner: "acme", name: "docs" },
      },
      domain: "docs.example.org",
    };
    const refusedResult: SiteSetupReturn = { status: "refused", reason: "missing grant" };

    expect(typeChecks.every(Boolean)).toBe(true);
    expect([minimalArgs.id, refusedResult.status]).toEqual(["acme/docs", "refused"]);
    expect(Option.fromNullishOr(withDomainArgs.domain)).toEqual(Option.some("docs.example.org"));
  });
});

test("extractResourceProviderManifest, validateResourceProvider, and manifest schema round-trip accept staticSiteHost", () => {
  const extracted = extractResourceProviderManifest({
    packageName: "jive-resource-provider-static-site-host",
    maybeConfiguredKind: Option.none(),
    entry: providerModule,
  });
  expect(Result.isSuccess(extracted)).toBe(true);
  if (Result.isFailure(extracted)) return;

  expect(extracted.success.kind).toBe("static-site-host");
  expect(extracted.success.exportName).toBe("staticSiteHost");
  expect(extracted.success.resourceTypes.map((rt) => rt.name)).toEqual(["site"]);
  const maybeSiteManifest = Arr.head(extracted.success.resourceTypes);
  expect(Option.isSome(maybeSiteManifest)).toBe(true);
  if (Option.isNone(maybeSiteManifest)) return;
  const siteManifest = maybeSiteManifest.value;

  expect(siteManifest.module).toBe("sites");
  expect(siteManifest.idParts).toEqual(Option.some(["owner", "name"]));
  expect(siteManifest.permissions).toEqual(["preview", "publish", "administer"]);
  expect(siteManifest.permissionCapabilities).toEqual(Option.some(site.permissionCapabilities));
  expect(siteManifest.operations.map((op) => op.name)).toEqual([
    "publishedFiles",
    "stageFiles",
    "publish",
    "publication",
    "stagePreviewFiles",
    "publishPreview",
    "previewPublication",
  ]);
  expect(Option.isSome(siteManifest.setup)).toBe(true);
  if (Option.isSome(site.setup)) {
    const expectedSetup = serializeSetup(site.setup.value, "site.setup");
    expect(Result.isSuccess(expectedSetup)).toBe(true);
    if (Result.isSuccess(expectedSetup)) {
      expect(siteManifest.setup).toEqual(Option.some(expectedSetup.success));
    }
  }

  const encoded = Schema.encodeSync(ResourceProviderManifestSchema)(extracted.success);
  const maybeEncodedSite = Arr.head(encoded.resourceTypes);
  expect(Option.isSome(maybeEncodedSite)).toBe(true);
  if (Option.isNone(maybeEncodedSite)) return;
  const encodedSite = maybeEncodedSite.value;

  expect(Option.fromUndefinedOr(encodedSite.idParts)).toEqual(Option.some(["owner", "name"]));
  expect("permissionCapabilities" in encodedSite).toBe(true);
  expect(Option.fromUndefinedOr(encodedSite.permissionCapabilities)).toEqual(Option.some(site.permissionCapabilities));
  const maybeEncodedSetup = Option.fromUndefinedOr(encodedSite.setup);
  expect(Option.isSome(maybeEncodedSetup)).toBe(true);
  if (Option.isSome(maybeEncodedSetup)) {
    expect(maybeEncodedSetup.value.requires).toBe("administer");
    expect(Option.fromUndefinedOr(maybeEncodedSetup.value.authorizeAt)).toEqual(Option.none());
    expect(maybeEncodedSetup.value.resourceArguments).toEqual([{ argument: "repository", provider: "git-host", resourceType: "repository", optional: false }]);
  }

  const decoded = Schema.decodeUnknownSync(ResourceProviderManifestSchema, { onExcessProperty: "error" })(encoded);
  expect(decoded).toEqual(extracted.success);

  const validated = validateResourceProvider({
    provider: staticSiteHost,
    exportName: "staticSiteHost",
    packageName: "jive-resource-provider-static-site-host",
    maybeConfiguredKind: Option.none(),
  });
  expect(Result.isSuccess(validated)).toBe(true);
});

describe("what a grant on a site is checked against", () => {
  const docs = { id: "acme/docs", reach: "acme", parts: { owner: "Acme", name: "docs" } };

  test("a repository no site can belong to is refused", () => {
    for (const repository of [
      { owner: "*", name: "docs" },
      { owner: "-acme", name: "docs" },
      { owner: "a".repeat(40), name: "docs" },
      { owner: "acme", name: ".." },
      { owner: "acme", name: "a/b" },
      { owner: "acme", name: "" },
      { owner: "acme", name: "a".repeat(101) },
    ]) {
      expect(id.fromParts(repository)).toEqual(Option.none());
      expect(createdIn.readId({ repository })).toEqual(Option.none());
    }
  });

  test("a site is created, and sites are listed, at the place that was checked", () => {
    expect(createdIn.id).toBe(id);
    expect(createdIn.write({ repository: { owner: "other", name: "other" } }, docs)).toEqual({ repository: { owner: "Acme", name: "docs" } });
    const place = listedIn === "everything" ? expect.unreachable("sites are listed under an owner") : listedIn;
    for (const owner of ["", "*", "acme/docs", "..", "-acme", "ac me"]) expect(place.readId({ owner })).toEqual(Option.none());
  });

  test("a preview job's preview permission only stages, publishes, and polls isolated previews; publish handles production; administer handles lifecycle", () => {
    expect(site.permissions).toEqual(["preview", "publish", "administer"]);
    expect(site.requires).toEqual({ create: "administer", get: "publish", list: "administer", update: "administer", remove: "administer" });
    const operations: Readonly<Record<string, OperationDefinition>> = site.operations;
    expect(Object.entries(operations).map(([name, { requires, authorizeOn, idArguments }]) => ({ name, requires, authorizeOn, idArguments }))).toEqual([
      { name: "publishedFiles", requires: "publish", authorizeOn: "resource", idArguments: [] },
      { name: "stageFiles", requires: "publish", authorizeOn: "resource", idArguments: [] },
      { name: "publish", requires: "publish", authorizeOn: "resource", idArguments: [] },
      { name: "publication", requires: "publish", authorizeOn: "resource", idArguments: [] },
      { name: "stagePreviewFiles", requires: "preview", authorizeOn: "resource", idArguments: [] },
      { name: "publishPreview", requires: "preview", authorizeOn: "resource", idArguments: [] },
      { name: "previewPublication", requires: "preview", authorizeOn: "resource", idArguments: [] },
    ]);
  });

  test("every resource type declares non-empty permissionCapabilities covering all of its permissions", () => {
    for (const resourceType of Object.values(staticSiteHost.resourceTypes)) {
      const capabilities: Readonly<Record<string, ReadonlyArray<string>>> = resourceType.permissionCapabilities;
      const entries = Object.entries(capabilities);
      expect(entries.map(([permission]) => permission)).toEqual([...resourceType.permissions]);
      for (const [, bullets] of entries) {
        expect(bullets.length).toBeGreaterThan(0);
        for (const bullet of bullets) expect(bullet.trim().length).toBeGreaterThan(0);
      }
    }
  });
});

type Sites = StaticSiteHostComponentApi["sites"];
type CallArgs = "connection" | "caller" | "id";
type Refusal = Infer<typeof refused>;

const expectedFile = v.object({ path: v.string(), sha: v.string() });
const expectedPublicationReturn = v.union(
  v.object({ status: v.literal("building") }),
  v.object({ status: v.literal("served") }),
  v.object({ status: v.literal("failed"), reason: v.string() }),
  missing,
);
const expectedArgs = {
  publishedFiles: {},
  stageFiles: { files: v.array(v.object({ path: v.string(), contentBase64: v.string() })) },
  publish: { files: v.array(expectedFile), message: v.string(), expectedHeadSha: v.optional(v.union(v.string(), v.null())) },
  publication: { revision: v.string() },
  stagePreviewFiles: { files: v.array(v.object({ path: v.string(), contentBase64: v.string() })) },
  publishPreview: { branch: v.string(), files: v.array(expectedFile), message: v.string() },
  previewPublication: { revision: v.string() },
};
const expectedReturns = {
  publishedFiles: v.union(v.object({ status: v.literal("found"), headSha: v.union(v.string(), v.null()), files: v.array(expectedFile) }), missing),
  stageFiles: v.union(v.object({ status: v.literal("staged"), files: v.array(expectedFile) }), missing),
  publish: v.union(v.object({ status: v.literal("published"), revision: v.string() }), missing),
  publication: expectedPublicationReturn,
  stagePreviewFiles: v.union(v.object({ status: v.literal("staged"), files: v.array(expectedFile) }), missing),
  publishPreview: v.union(v.object({ status: v.literal("published"), revision: v.string(), url: v.string() }), missing),
  previewPublication: expectedPublicationReturn,
};

type PublishingTypeChecks = [
  Assert<Equal<keyof FunctionArgs<Sites["publishedFiles"]>, CallArgs>>,
  Assert<Equal<FunctionReturnType<Sites["publishedFiles"]>, Infer<typeof expectedReturns.publishedFiles> | Refusal>>,
  Assert<Equal<keyof FunctionArgs<Sites["stageFiles"]>, CallArgs | "files">>,
  Assert<Equal<FunctionArgs<Sites["stageFiles"]>["files"], Infer<typeof expectedArgs.stageFiles.files>>>,
  Assert<Equal<FunctionReturnType<Sites["stageFiles"]>, Infer<typeof expectedReturns.stageFiles> | Refusal>>,
  Assert<Equal<keyof FunctionArgs<Sites["publish"]>, CallArgs | "files" | "message" | "expectedHeadSha">>,
  Assert<Equal<FunctionArgs<Sites["publish"]>["files"], Infer<typeof expectedArgs.publish.files>>>,
  Assert<Equal<IsAssignable<Record<string, never>, Pick<FunctionArgs<Sites["publish"]>, "expectedHeadSha">>, true>>,
  Assert<Equal<FunctionArgs<Sites["publish"]>["expectedHeadSha"], Infer<typeof expectedArgs.publish.expectedHeadSha>>>,
  Assert<Equal<FunctionReturnType<Sites["publish"]>, Infer<typeof expectedReturns.publish> | Refusal>>,
  Assert<Equal<keyof FunctionArgs<Sites["stagePreviewFiles"]>, CallArgs | "files">>,
  Assert<Equal<FunctionArgs<Sites["stagePreviewFiles"]>["files"], Infer<typeof expectedArgs.stagePreviewFiles.files>>>,
  Assert<Equal<FunctionReturnType<Sites["stagePreviewFiles"]>, Infer<typeof expectedReturns.stagePreviewFiles> | Refusal>>,
  Assert<Equal<keyof FunctionArgs<Sites["publishPreview"]>, CallArgs | "branch" | "files" | "message">>,
  Assert<Equal<FunctionArgs<Sites["publishPreview"]>["branch"], string>>,
  Assert<Equal<FunctionArgs<Sites["publishPreview"]>["files"], Infer<typeof expectedArgs.publishPreview.files>>>,
  Assert<Equal<FunctionArgs<Sites["publishPreview"]>["message"], string>>,
  Assert<Equal<FunctionReturnType<Sites["publishPreview"]>, Infer<typeof expectedReturns.publishPreview> | Refusal>>,
  Assert<Equal<keyof FunctionArgs<Sites["previewPublication"]>, CallArgs | "revision">>,
  Assert<Equal<FunctionReturnType<Sites["previewPublication"]>, Infer<typeof expectedReturns.previewPublication> | Refusal>>,
];

describe("publishing a site's files", () => {
  test("types each publishing and preview function's arguments and answers", () => {
    const typeChecks: PublishingTypeChecks = [
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ];
    expect(typeChecks.every(Boolean)).toBe(true);
  });

  test.each([
    { operation: "publishedFiles" as const },
    { operation: "stageFiles" as const },
    { operation: "publish" as const },
    { operation: "publication" as const },
    { operation: "stagePreviewFiles" as const },
    { operation: "publishPreview" as const },
    { operation: "previewPublication" as const },
  ])("$operation takes and answers what the contract says, and never an archive address", ({ operation }) => {
    const declared = site.operations[operation];
    expect(serializePropertyValidators(declared.args, `${operation}.args`)).toEqual(serializePropertyValidators(expectedArgs[operation], `${operation}.args`));
    expect(serializeValidator(declared.returns, `${operation}.returns`)).toEqual(serializeValidator(expectedReturns[operation], `${operation}.returns`));
    expect(Object.keys(declared.args)).not.toContain("archiveUrl");
  });

  test("keeps a site's files and each staging call within what Convex carries", () => {
    // https://docs.convex.dev/production/state/limits: 8,192 elements per array; 16 MiB of arguments, 5 MiB in a Node.js action.
    const CONVEX_ARRAY_ELEMENTS = 8192;
    const NODE_ACTION_ARGUMENT_BYTES = 5 * 1024 * 1024;
    expect(siteFileLimits.mostFiles).toBeLessThan(CONVEX_ARRAY_ELEMENTS);
    expect(siteFileLimits.mostStagedFiles).toBeLessThan(CONVEX_ARRAY_ELEMENTS);
    const base64Bytes = Math.ceil(siteFileLimits.mostStagedBytes / 3) * 4;
    // Each path at its longest, every character three bytes of UTF-8.
    const pathsBytes = siteFileLimits.mostStagedFiles * siteFileLimits.longestPath * 3;
    expect(base64Bytes + pathsBytes).toBeLessThan(NODE_ACTION_ARGUMENT_BYTES);
    expect(providerModule.siteFileLimits).toBe(siteFileLimits);
  });
});
