import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const configPath = path.join(root, "assets/data/distribution-platforms.json");
const artifactMetadataPath = path.join(root, "assets/data/artifact-metadata.json");
const resolvedArtifactMetadataPath = path.join(dist, "assets/data/resolved-artifact-metadata.json");
const socialPreviewRelativePath = "assets/branding/social-preview-v2.png";
const legacySocialPreviewRelativePath = "assets/branding/social-preview.png";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function gitLastmod(relativePaths) {
  const value = execFileSync(
    "git",
    ["log", "-1", "--format=%cs", "--", ...relativePaths],
    { cwd: root, encoding: "utf8" }
  ).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("Cannot derive a valid Git-based lastmod date for: " + relativePaths.join(", "));
  }
  const parsed = new Date(value + "T00:00:00.000Z");
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ||
      value > new Date().toISOString().slice(0, 10)) {
    throw new Error("Invalid or future Git-based lastmod date: " + value);
  }
  return value;
}

function urlMetadataMarkup(artifact) {
  return [
    '<link rel="canonical" href="' + escapeHtml(artifact.url) + '">',
    '<link rel="ai-catalog" type="application/ai-catalog+json" href="https://vocab.danielberanek.cz/.well-known/ai-catalog.json">',
    '<link rel="ard" type="application/json" href="https://apps.danielberanek.cz/.well-known/ard.json">',
    '<link rel="sitemap" type="application/xml" href="' + escapeHtml(sitemapUrl) + '">',
    '<link rel="alternate" type="text/plain" href="' + escapeHtml(llmsUrl) + '" title="LLM-readable overview">',
    '<meta property="og:url" content="' + escapeHtml(artifact.url) + '">',
    '<meta property="og:image" content="' + escapeHtml(socialPreviewUrl) + '">',
    '<meta property="og:image:secure_url" content="' + escapeHtml(socialPreviewUrl) + '">',
    '<meta name="twitter:image" content="' + escapeHtml(socialPreviewUrl) + '">',
    '<link rel="alternate" type="application/json" href="' + escapeHtml(resolvedArtifactMetadataUrl) + '" title="Machine-readable artifact metadata">'
  ].join("\n  ");
}

function injectUrlMetadata(html, artifact, label) {
  const marker = "<!-- GENERATED_URL_METADATA -->";
  const count = html.split(marker).length - 1;
  if (!artifact || count !== 1) {
    throw new Error("Expected one generated URL metadata marker and a matching artifact in " + label + "; found " + count + ".");
  }
  return html.replace(marker, urlMetadataMarkup(artifact));
}

function renderSiteTemplate(template, replacements, label) {
  let rendered = template;
  for (const [token, value] of Object.entries(replacements)) {
    if (!rendered.includes(token)) throw new Error("Missing template token " + token + " in " + label);
    rendered = rendered.replaceAll(token, String(value));
  }
  if (rendered.includes("{{")) {
    throw new Error("Unresolved template token in " + label);
  }
  return rendered;
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

const pngCrcTable = new Uint32Array(256);
for (let index = 0; index < 256; index++) {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
  pngCrcTable[index] = value >>> 0;
}

function pngCrc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = pngCrcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function validatePng(buffer, expectedWidth, expectedHeight, label) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(signature)) {
    throw new Error(label + " does not have a valid PNG signature.");
  }
  let offset = 8;
  let hasHeader = false;
  let hasImageData = false;
  let hasEnd = false;
  while (offset < buffer.length) {
    if (offset + 12 > buffer.length) throw new Error(label + " has a truncated PNG chunk header.");
    const length = buffer.readUInt32BE(offset);
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > buffer.length) throw new Error(label + " has a truncated PNG chunk.");
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const typeAndData = buffer.subarray(offset + 4, offset + 8 + length);
    const storedCrc = buffer.readUInt32BE(offset + 8 + length);
    if (pngCrc32(typeAndData) !== storedCrc) throw new Error(label + " has an invalid " + type + " chunk CRC.");
    if (type === "IHDR") {
      if (hasHeader || length !== 13) throw new Error(label + " has an invalid IHDR chunk.");
      hasHeader = true;
      const width = buffer.readUInt32BE(offset + 8);
      const height = buffer.readUInt32BE(offset + 12);
      if (width !== expectedWidth || height !== expectedHeight) {
        throw new Error(label + " must be " + expectedWidth + "x" + expectedHeight + " pixels.");
      }
    }
    if (type === "IDAT") hasImageData = true;
    if (type === "IEND") {
      if (length !== 0) throw new Error(label + " has an invalid IEND chunk.");
      hasEnd = true;
      if (chunkEnd !== buffer.length) throw new Error(label + " has trailing bytes after IEND.");
      offset = chunkEnd;
      break;
    }
    offset = chunkEnd;
  }
  if (!hasHeader || !hasImageData || !hasEnd) throw new Error(label + " is incomplete; IHDR, IDAT and IEND are required.");
}


const config = JSON.parse(await fs.readFile(configPath, "utf8"));
const artifactMetadata = JSON.parse(await fs.readFile(artifactMetadataPath, "utf8"));
const entityRegistryLockPath = path.join(root, "assets/data/entity-registry.lock.json");
const entityRegistrySnapshotPath = path.join(root, "assets/data/entity-registry.snapshot.json");
const entityRegistryLock = JSON.parse(await fs.readFile(entityRegistryLockPath, "utf8"));
const entityRegistry = JSON.parse(await fs.readFile(entityRegistrySnapshotPath, "utf8"));
if (entityRegistry.status !== "canonical-approved" ||
    entityRegistry.registry_version !== entityRegistryLock.registry_version ||
    !/^[0-9a-f]{40}$/.test(entityRegistryLock.registry_commit ?? "")) {
  throw new Error("The pinned Entity Registry is missing, unapproved, or inconsistent with its lock.");
}
const entityByKey = new Map(entityRegistry.entities.map((entity) => [entity.key, entity]));
function requireEntity(key) {
  const entity = entityByKey.get(key);
  if (!entity || entity.status !== "active") throw new Error("Missing active Entity Registry record: " + key);
  return entity;
}
const personIdentity = requireEntity("person-daniel-beranek");
const plannerIdentity = requireEntity("software-agentic-er-guardrail-planner");
requireEntity("service-dio-odi-mcp-api");
requireEntity("software-dio-odi-mcp");
const legacyAuthor = artifactMetadata.author;
if (legacyAuthor.id !== personIdentity["@id"] ||
    legacyAuthor.name !== personIdentity.name ||
    legacyAuthor.url !== personIdentity.url ||
    JSON.stringify(legacyAuthor.same_as) !== JSON.stringify(personIdentity.sameAs ?? [])) {
  throw new Error("Local author metadata diverges from the pinned Entity Registry.");
}
artifactMetadata.author = {
  id: personIdentity["@id"],
  name: personIdentity.name,
  url: personIdentity.url,
  same_as: personIdentity.sameAs ?? []
};
const plannerSourceArtifact = artifactMetadata.artifacts.find((artifact) => artifact.id === "planner-product");
if (!plannerSourceArtifact ||
    plannerSourceArtifact.name !== plannerIdentity.name ||
    plannerSourceArtifact.url !== plannerIdentity.url ||
    plannerSourceArtifact.schema_type !== "SoftwareApplication") {
  throw new Error("Planner product metadata diverges from its canonical Entity Registry identity.");
}
const siteRootUrl = new URL(artifactMetadata.site.url);
if (siteRootUrl.protocol !== "https:" || !siteRootUrl.pathname.endsWith("/") || siteRootUrl.search || siteRootUrl.hash) {
  throw new Error("site.url must be an HTTPS URL ending in a slash, without query or fragment.");
}
const base = siteRootUrl.href.endsWith("/") ? siteRootUrl.href.slice(0, -1) : siteRootUrl.href;
const sitemapUrl = new URL("sitemap.xml", siteRootUrl).href;
const llmsUrl = new URL("llms.txt", siteRootUrl).href;
const socialPreviewUrl = new URL(socialPreviewRelativePath, siteRootUrl).href;
const resolvedArtifactMetadataUrl = new URL("assets/data/resolved-artifact-metadata.json", siteRootUrl).href;
if (artifactMetadata.site.id !== siteRootUrl.href + "#website") {
  throw new Error("site.id must be derived from site.url and end in #website.");
}
const registrySource = artifactMetadata.registry_source;
async function loadRegistryResource(filePath, snapshotPath) {
  const url = `https://raw.githubusercontent.com/${registrySource.repository}/${registrySource.ref}/${filePath}`;
  try {
    const response = await fetch(url, { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return { text: await response.text(), fetched_from: url, url };
  } catch (error) {
    const localPath = path.join(root, snapshotPath);
    if (!(await exists(localPath))) throw new Error("Unable to fetch registry " + filePath + " and no snapshot fallback exists: " + error.message);
    return { text: await fs.readFile(localPath, "utf8"), fetched_from: snapshotPath, url };
  }
}

const keywordResource = await loadRegistryResource(registrySource.file, registrySource.snapshot_path);
const worksResource = await loadRegistryResource(registrySource.works_file, registrySource.works_snapshot_path);
const relationsResource = await loadRegistryResource(registrySource.relations_file, registrySource.relations_snapshot_path);
const registryText = keywordResource.text;
const keywordRegistrySha256 = createHash("sha256").update(registryText).digest("hex");
const keywordRegistry = JSON.parse(registryText);
const worksRegistry = JSON.parse(worksResource.text);
const relationsRegistry = JSON.parse(relationsResource.text);
const worksRegistrySha256 = createHash("sha256").update(worksResource.text).digest("hex");
const relationsRegistrySha256 = createHash("sha256").update(relationsResource.text).digest("hex");
if (!Array.isArray(worksRegistry.works) || !worksRegistry.registry_version) throw new Error("The DIO/ODI works registry is malformed.");
if (!Array.isArray(relationsRegistry.relations) || !relationsRegistry.registry_version) throw new Error("The DIO/ODI relations registry is malformed.");
if (worksRegistry.author?.person_uri !== artifactMetadata.author.id ||
    worksRegistry.author?.name !== artifactMetadata.author.name) {
  throw new Error("The DIO/ODI works-registry author must match the pinned Entity Registry Person.");
}
function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value ?? "");
  if (!match) throw new Error("Invalid semantic version in keyword registry: " + value);
  return match.slice(1).map(Number);
}
function compareVersions(left, right) {
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}
const registryVersion = parseVersion(keywordRegistry.registry_version);
const minimumRegistryVersion = parseVersion(registrySource.minimum_registry_version);
if (keywordRegistry.status !== registrySource.status_required || registryVersion[0] !== registrySource.compatible_major || compareVersions(registryVersion, minimumRegistryVersion) < 0) {
  throw new Error("Expected canonical-approved keyword registry >=" + registrySource.minimum_registry_version + " within compatible major " + registrySource.compatible_major + "; received " + keywordRegistry.registry_version + " (" + keywordRegistry.status + ").");
}
if (!Array.isArray(artifactMetadata.artifacts) || artifactMetadata.artifacts.length !== 3) {
  throw new Error("Expected exactly three registered public artefacts.");
}

const keywordOrder = keywordRegistry.export_policy?.chunk_order;
if (!Array.isArray(keywordOrder) || keywordOrder.length !== 7) throw new Error("Canonical keyword chunk order is missing or incomplete.");

function resolveCanonicalProfile(profileId, profile, requireAllRationales) {
  if (!profile) throw new Error("Missing keyword profile: " + profileId);
  const selections = profile.chunks ?? {};
  if (selections.C0_identity_invariant !== "all") throw new Error(profileId + ": C0 must be exported in full.");
  const c1 = selections.C1_reconstruction_environments;
  if (!Array.isArray(c1)) throw new Error(profileId + ": C1 must be an explicit ordered subset, never 'all'.");
  const rationale = profile.term_rationales ?? {};
  const resolved = [];
  const byChunk = {};
  const seen = new Set();

  for (const chunkName of keywordOrder) {
    const sourceTerms = keywordRegistry.chunks?.[chunkName]?.terms;
    if (!Array.isArray(sourceTerms)) throw new Error("Canonical chunk " + chunkName + " has no term list.");
    const selected = selections[chunkName];
    let terms;
    if (selected === "all") {
      terms = sourceTerms;
    } else if (selected === "none" || selected === undefined) {
      terms = [];
    } else if (Array.isArray(selected)) {
      terms = selected;
      if (chunkName !== "C2_work_positioning") {
        const positions = terms.map((term) => sourceTerms.indexOf(term));
        if (positions.some((position) => position < 0) || positions.some((position, index) => index > 0 && positions[index - 1] >= position)) {
          throw new Error(profileId + ": " + chunkName + " must be a unique subsequence of the canonical chunk order.");
        }
      } else if (new Set(terms.map((term) => term.toLowerCase())).size !== terms.length) {
        throw new Error(profileId + ": duplicate C2 terms are not permitted.");
      }
    } else {
      throw new Error(profileId + ": invalid selector for " + chunkName + ".");
    }
    byChunk[chunkName] = terms;
    for (const term of terms) {
      const folded = term.toLowerCase();
      if (!seen.has(folded)) { seen.add(folded); resolved.push(term); }
    }
  }

  if (Array.isArray(profile.resolved_keywords) && profile.resolved_keywords.join("\\u0000") !== resolved.join("\\u0000")) {
    throw new Error(profileId + ": resolved_keywords does not match the ordered canonical chunk projection.");
  }
  if (requireAllRationales && profile.resolved_keywords !== undefined) {
    throw new Error(profileId + ": derived surface profiles must generate their keyword sequence from selectors, not store a duplicate resolved list.");
  }
  if (!requireAllRationales && !Array.isArray(profile.resolved_keywords)) {
    throw new Error(profileId + ": canonical work profiles must include a resolved_keywords sequence.");
  }
  const c0 = new Set(keywordRegistry.chunks.C0_identity_invariant.terms);
  const requiredRationales = requireAllRationales ? new Set(resolved.filter((term) => !c0.has(term))) : new Set(c1);
  if (Object.keys(rationale).length !== requiredRationales.size || [...requiredRationales].some((term) => !rationale[term]?.trim())) {
    throw new Error(profileId + ": selected keyword rationale coverage is incomplete.");
  }
  if (Object.keys(rationale).some((term) => !requiredRationales.has(term))) throw new Error(profileId + ": rationale exists for an unselected keyword.");
  if (selections.C4_semantic_connectome !== "all" && selections.C4_semantic_connectome !== "none") throw new Error(profileId + ": K6 must be complete or absent.");
  return { profile, keywords: resolved, chunks: byChunk };
}

function resolveKeywordProfile(profileId) {
  const profile = keywordRegistry.surface_profiles?.[profileId];
  if (!profile || profile.status !== "canonical-approved") throw new Error("Missing or unapproved keyword surface profile: " + profileId);
  return resolveCanonicalProfile(profileId, profile, true);
}

function resolveWorkKeywordProfile(workId, work) {
  if (work.keyword_profile_status !== "canonical-approved") throw new Error(workId + ": work keyword profile is not canonical-approved.");
  const profileId = work.keyword_profile;
  const profile = keywordRegistry.work_profiles?.[profileId];
  if (!profile) throw new Error(workId + ": missing canonical work keyword profile " + profileId);
  return resolveCanonicalProfile(profileId, profile, false);
}

const resolvedArtifacts = artifactMetadata.artifacts.map((artifact) => {
  if (!artifact.id || !artifact.page || !artifact.url || !artifact.schema_type || !artifact.keyword_profile_id) {
    throw new Error("Each artefact needs id, page, URL, schema type and keyword profile ID.");
  }
  const relativePagePath = artifact.page === "index.html"
    ? ""
    : artifact.page.endsWith("/index.html")
      ? artifact.page.slice(0, -"index.html".length)
      : null;
  if (relativePagePath === null) throw new Error(artifact.id + ": page must be index.html or a nested index.html path.");
  const expectedUrl = new URL(relativePagePath, siteRootUrl).href;
  if (artifact.url !== expectedUrl) {
    throw new Error(artifact.id + ": artifact URL must be derived from site.url and its page path; expected " + expectedUrl);
  }
  const projection = resolveKeywordProfile(artifact.keyword_profile_id);
  return { ...artifact, keyword_chunks: projection.chunks, keywords: projection.keywords, keyword_rationales: projection.profile.term_rationales };
});

function normalizeWorkIdentifier(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim().replace(/[),.;]+$/, "");
  const doiMatch = trimmed.match(/^(?:https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/[^?#\s]+)$/i);
  if (doiMatch) return "doi:" + doiMatch[1].replace(/\/+$/, "").toLowerCase();
  const arxivMatch = trimmed.match(/^(?:https?:\/\/)?arxiv\.org\/abs\/([0-9]+\.[0-9]{4,5}(?:v[0-9]+)?)$/i);
  if (arxivMatch) return "arxiv:" + arxivMatch[1].toLowerCase();
  return trimmed.replace(/\/+$/, "").toLowerCase();
}

function identifiersForWork(work) {
  const values = [
    work.version_doi, work.concept_doi, work.current_version_doi, work.preferred_relation_identifier,
    work.canonical_url, work.endpoint, work.repository, work.reference_vocabulary_uri, work.namespace_document, work.site_homepage,
    work.reference_model_concept_doi, work.reference_model_concept_doi_url,
    work.current_release?.doi, work.current_release?.url,
    work.arxiv?.concept_url, work.arxiv?.version_url, work.arxiv?.pdf_url, work.arxiv?.html_url,
    work.arxiv?.id ? "https://arxiv.org/abs/" + work.arxiv.id : null,
    ...(work.versions ?? []).flatMap((version) => [version.doi, version.url, version.concept_url]),
    ...(work.releases ?? []).flatMap((release) => [release.doi, release.url])
  ];
  return [...new Set(values.map(normalizeWorkIdentifier).filter(Boolean))];
}

const workById = new Map(worksRegistry.works.map((work) => [work.id, work]));
const workIdsByIdentifier = new Map();
for (const work of worksRegistry.works) {
  for (const identifier of identifiersForWork(work)) {
    const owners = workIdsByIdentifier.get(identifier) ?? [];
    if (!owners.includes(work.id)) owners.push(work.id);
    workIdsByIdentifier.set(identifier, owners);
  }
}

function matchRegistryWork(identifier, context) {
  const normalized = normalizeWorkIdentifier(identifier);
  if (!normalized) return null;
  const owners = workIdsByIdentifier.get(normalized) ?? [];
  if (owners.length > 1) throw new Error("Ambiguous DIO/ODI work identifier " + identifier + " in " + context + ": " + owners.join(", "));
  return owners[0] ?? null;
}

function expandDerivedLineage(seedIds) {
  const result = new Set(seedIds);
  const queue = [...seedIds];
  while (queue.length) {
    const current = queue.shift();
    for (const edge of relationsRegistry.relations) {
      if (edge.subject === current && edge.relation === "isDerivedFrom" && workById.has(edge.object) && !result.has(edge.object)) {
        result.add(edge.object);
        queue.push(edge.object);
      }
    }
  }
  return [...result];
}

function resolveWorkIdSet(items, context) {
  const ids = new Set();
  for (const item of items ?? []) {
    const workId = matchRegistryWork(item.id, context);
    if (workId) ids.add(workId);
    else if (["https://doi.org/10.","http://doi.org/10.","https://dx.doi.org/10.","https://arxiv.org/abs/","http://arxiv.org/abs/"].some((prefix) => item.id.toLowerCase().startsWith(prefix))) {
    }
  }
  return ids;
}

const artifactRelations = [];
for (const artifact of resolvedArtifacts) {
  const citationIds = resolveWorkIdSet(artifact.citations, artifact.id + " citations");
  const basedOnIds = resolveWorkIdSet(artifact.based_on, artifact.id + " isBasedOn");
  const technologyIds = new Set();
  const technologyRelationsById = new Map();
  for (const technology of artifact.technologies ?? []) {
    const candidate = technology.endpoint ?? technology.url ?? technology.repository;
    const workId = matchRegistryWork(candidate, artifact.id + " technology " + technology.name);
    if (workId) {
      technologyIds.add(workId);
      const predicate = technology.status === "optional"
        ? "offersOptionalIntegration"
        : technology.status === "referenced"
          ? "referencesTechnology"
          : "usesTechnology";
      const current = technologyRelationsById.get(workId);
      if (!current || predicate === "usesTechnology") {
        technologyRelationsById.set(workId, { predicate, name: technology.name, status: technology.status ?? null, role: technology.role ?? null });
      }
    }
  }
  const runtimeEndpoint = artifact.reference_run?.endpoint;
  const runtimeWorkId = matchRegistryWork(runtimeEndpoint, artifact.id + " reference run");
  if (runtimeWorkId) {
    technologyIds.add(runtimeWorkId);
    if (!technologyRelationsById.has(runtimeWorkId)) {
      technologyRelationsById.set(runtimeWorkId, { predicate: "usesTechnology", name: artifact.reference_run.mcp_server ?? "Runtime reference service", status: "used", role: artifact.reference_run.reference_scope ?? null });
    }
  }
  const localBasedOnIds = new Set();
  for (const item of artifact.based_on ?? []) {
    const local = resolvedArtifacts.find((candidate) =>
      item.id === candidate.url || item.id === candidate.url + "#product" || item.id === candidate.url + "#webpage"
    );
    if (local) localBasedOnIds.add(local.id);
  }
  const directWorkIds = new Set([...citationIds, ...basedOnIds]);
  const derivedClosure = new Set(expandDerivedLineage([...directWorkIds]));
  const derivedSourceIds = new Set([...derivedClosure].filter((id) => !directWorkIds.has(id)));
  const relatedWorkIds = new Set([...directWorkIds, ...derivedSourceIds, ...technologyIds]);
  artifact.cited_work_ids = [...citationIds];
  artifact.declared_based_on_work_ids = [...basedOnIds];
  artifact.upstream_derivation_work_ids = [...derivedSourceIds];
  artifact.technology_work_ids = [...technologyIds];
  artifact.referenced_work_ids = [...relatedWorkIds];
  artifact.local_artifact_based_on_ids = [...localBasedOnIds];
  artifact.keyword_inheritance = "none";
  for (const id of citationIds) artifactRelations.push({ subject: artifact.id, subject_uri: artifact.url, predicate: "cites", object: id, object_uri: canonicalWorkUri(workById.get(id)) });
  for (const id of basedOnIds) artifactRelations.push({ subject: artifact.id, subject_uri: artifact.url, predicate: "isBasedOn", object: id, object_uri: canonicalWorkUri(workById.get(id)) });
  for (const id of technologyIds) {
    const relation = technologyRelationsById.get(id) ?? { predicate: "usesTechnology" };
    artifactRelations.push({
      subject: artifact.id,
      subject_uri: artifact.url,
      predicate: relation.predicate,
      object: id,
      object_uri: canonicalWorkUri(workById.get(id)),
      technology_name: relation.name ?? null,
      technology_status: relation.status ?? null,
      role: relation.role ?? null
    });
  }
  for (const id of derivedSourceIds) artifactRelations.push({ subject: artifact.id, subject_uri: artifact.url, predicate: "hasUpstreamSource", object: id, object_uri: canonicalWorkUri(workById.get(id)) });
  for (const id of localBasedOnIds) {
    const target = resolvedArtifacts.find((candidate) => candidate.id === id);
    artifactRelations.push({ subject: artifact.id, subject_uri: artifact.url, predicate: "isBasedOn", object: id, object_uri: target.url });
  }
  for (const relation of artifact.related_artifacts ?? []) {
    const target = resolvedArtifacts.find((candidate) => candidate.id === relation.id);
    if (!target) throw new Error(artifact.id + ": unknown related artifact " + relation.id);
    artifactRelations.push({ subject: artifact.id, subject_uri: artifact.url, predicate: relation.relation, object: target.id, object_uri: target.url });
  }
}

const allReferencedWorkIds = new Set(resolvedArtifacts.flatMap((artifact) => artifact.referenced_work_ids));
const directlyReferencedBy = new Map();
const presentInDerivedLineageOf = new Map();
const usedAsTechnologyBy = new Map();
for (const artifact of resolvedArtifacts) {
  for (const workId of new Set([...(artifact.cited_work_ids ?? []), ...(artifact.declared_based_on_work_ids ?? [])])) {
    const ids = directlyReferencedBy.get(workId) ?? [];
    ids.push(artifact.id);
    directlyReferencedBy.set(workId, ids);
  }
  for (const workId of artifact.upstream_derivation_work_ids ?? []) {
    const ids = presentInDerivedLineageOf.get(workId) ?? [];
    ids.push(artifact.id);
    presentInDerivedLineageOf.set(workId, ids);
  }
  for (const workId of artifact.technology_work_ids ?? []) {
    const ids = usedAsTechnologyBy.get(workId) ?? [];
    ids.push(artifact.id);
    usedAsTechnologyBy.set(workId, ids);
  }
}
const referencedWorkProfiles = [...allReferencedWorkIds].map((workId) => {
  const work = workById.get(workId);
  if (!work) throw new Error("Missing referenced DIO/ODI work: " + workId);
  const projection = resolveWorkKeywordProfile(workId, work);
  return {
    id: workId,
    title: work.title,
    artifact_type: work.type,
    artifact_role: work.artifact_role ?? work.role ?? work.purpose ?? null,
    lifecycle_status: work.lifecycle_status ?? work.status ?? work.publication_status ?? null,
    keyword_profile_status: work.keyword_profile_status,
    keyword_profile_id: work.keyword_profile,
    directly_referenced_by_artifact_ids: directlyReferencedBy.get(workId) ?? [],
    present_in_derived_lineage_of_artifact_ids: presentInDerivedLineageOf.get(workId) ?? [],
    used_as_technology_by_artifact_ids: usedAsTechnologyBy.get(workId) ?? [],
    keywords: projection.keywords,
    keyword_chunks: projection.chunks,
    keyword_rationales: projection.profile.term_rationales ?? {},
    source_record: work
  };
});
const referenceRelations = relationsRegistry.relations.filter((edge) => allReferencedWorkIds.has(edge.subject) && allReferencedWorkIds.has(edge.object));

const reconstructionTaxonomyTerms = new Set(keywordRegistry.chunks.C5_failures_robustness.terms.filter((term) => term !== "entity resolution"));
for (const artifact of resolvedArtifacts) {
  const leakedTerms = artifact.keywords.filter((term) => reconstructionTaxonomyTerms.has(term));
  if (leakedTerms.length && artifact.keyword_policy?.allow_reconstruction_taxonomy !== true) {
    throw new Error(artifact.id + ": DIO Reconstruction Failure taxonomy terms require an explicit substantive-coverage exception; found " + leakedTerms.join(", "));
  }
}
if (!referencedWorkProfiles.some((profile) => profile.id === "taxonomic-note" && profile.keywords.includes("Reconstruction Failure Modes"))) {
  throw new Error("The cited Reconstruction Failure Modes taxonomic note must remain independently discoverable with its own canonical keyword profile.");
}

const pages = resolvedArtifacts.map((artifact) => artifact.page);
if (new Set(pages).size !== pages.length || pages.slice().sort().join("|") !== ["demo/index.html","index.html","methodology/index.html"].sort().join("|")) {
  throw new Error("Artifact metadata must cover each public page exactly once.");
}
if (!Array.isArray(config.platforms) || config.platforms.length === 0) {
  throw new Error("Add at least one platform to assets/data/distribution-platforms.json.");
}

const allIds = new Set();
for (const platform of config.platforms) {
  if (!platform.id || allIds.has(platform.id)) {
    throw new Error("Distribution platform IDs must be present and unique.");
  }
  allIds.add(platform.id);
  if (!["available", "planned", "disabled"].includes(platform.availability)) {
    throw new Error("Platform availability must be available, planned or disabled.");
  }
  if (platform.availability === "available") {
    if (platform.affiliate !== true) {
      throw new Error("Every available distribution platform must use an affiliate link.");
    }
    const url = new URL(platform.url);
    if (url.protocol !== "https:") {
      throw new Error("Available platform URLs must use HTTPS.");
    }
    if (!platform.name || !platform.button_label) {
      throw new Error("Available platforms need a name and button label.");
    }
  }
}

const agensi = config.platforms.find((platform) => platform.id === "agensi");
const expectedAgensiUrl = "https://www.agensi.io/r/DANIELBERANEK?to=/skills/agentic-entity-resolution-guardrail-planner";
if (!agensi || agensi.availability !== "available" || agensi.url !== expectedAgensiUrl || agensi.affiliate !== true) {
  throw new Error("Agensi must remain available through the configured affiliate route.");
}

const platforms = config.platforms
  .filter((platform) => platform.availability === "available")
  .sort((a, b) => {
    if (Boolean(a.primary) !== Boolean(b.primary)) return a.primary ? -1 : 1;
    return (a.order ?? 100) - (b.order ?? 100);
  });

if (platforms.length === 0) throw new Error("No available distribution platforms are configured.");

const productPageArtifact = resolvedArtifacts.find((artifact) => artifact.id === "planner-product");
const methodologyPageArtifact = resolvedArtifacts.find((artifact) => artifact.id === "planner-methodology");
const demoPageArtifact = resolvedArtifacts.find((artifact) => artifact.id === "planner-demo");
if (!productPageArtifact || !methodologyPageArtifact || !demoPageArtifact) {
  throw new Error("Product, methodology and demo artifacts are all required for URL generation.");
}

const platformMarkup = platforms.map((platform, index) => {
  const style = index === 0 ? "platform-link-primary" : "platform-link-secondary";
  const aria = "Get Agentic Entity Resolution Guardrail Planner on " + platform.name;
  return '<a class="platform-link ' + style + '" href="' + escapeHtml(platform.url) +
    '" target="_blank" rel="sponsored nofollow noopener noreferrer" aria-label="' + escapeHtml(aria) + '">' +
    escapeHtml(platform.button_label) + ' <span aria-hidden="true">↗</span><span class="platform-name">' +
    escapeHtml(platform.name) + '</span></a>';
}).join("\n");

await fs.rm(dist, { recursive: true, force: true });
await fs.mkdir(dist, { recursive: true });

let html = await fs.readFile(path.join(root, "index.html"), "utf8");
const expectedHomepageHeadline = productPageArtifact.headline;
const homepageH1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
const actualHomepageHeadline = homepageH1?.[1]
  .replace(/<[^>]*>/g, "")
  .replace(/&amp;/g, "&")
  .replace(/\s+/g, " ")
  .trim();
if (!expectedHomepageHeadline || actualHomepageHeadline !== expectedHomepageHeadline) {
  throw new Error("Homepage H1 does not match the canonical Planner artifact headline.");
}
const marker = "<!-- PLATFORM_LINKS -->";
const markerCount = html.split(marker).length - 1;
if (markerCount !== 3) {
  throw new Error("Expected exactly three distribution-platform insertion points; found " + markerCount + ".");
}
html = html.split(marker).join(platformMarkup);
if (html.includes(marker)) throw new Error("Unresolved distribution-platform insertion point.");
html = injectUrlMetadata(html, productPageArtifact, "index.html");

if (/href=["']https:\/\/www\.agensi\.io\/skills\//i.test(html)) {
  throw new Error("A direct Agensi Skill URL was found. Purchase links must use the affiliate route.");
}
if (/(?:\$|€)\s?\d|(?:USD|EUR|CZK)\s?\d/i.test(html)) {
  throw new Error("A fixed price was found in the product page. Pricing belongs on the distribution platform.");
}
if (!html.includes('rel="sponsored nofollow noopener noreferrer"')) {
  throw new Error("Affiliate links must carry sponsored and safe external-link attributes.");
}

const ctaUrlCount = html.split(expectedAgensiUrl).length - 1;
if (ctaUrlCount !== markerCount) {
  throw new Error("Expected one Agensi affiliate URL per CTA placement; found " + ctaUrlCount + ".");
}

await fs.writeFile(path.join(dist, "index.html"), html, "utf8");
await fs.mkdir(path.join(dist, "methodology"), { recursive: true });
const methodologyHtml = injectUrlMetadata(
  await fs.readFile(path.join(root, "methodology/index.html"), "utf8"),
  methodologyPageArtifact,
  "methodology/index.html"
);
await fs.writeFile(path.join(dist, "methodology/index.html"), methodologyHtml, "utf8");
await fs.cp(path.join(root, "assets"), path.join(dist, "assets"), { recursive: true });
await fs.cp(path.join(root, "demo-for-agensi"), path.join(dist, "demo-for-agensi"), { recursive: true });
await fs.mkdir(path.join(dist, "demo"), { recursive: true });
const demoHtml = injectUrlMetadata(
  await fs.readFile(path.join(root, "demo/index.html"), "utf8"),
  demoPageArtifact,
  "demo/index.html"
);
await fs.writeFile(path.join(dist, "demo/index.html"), demoHtml, "utf8");

const robotsTemplate = await fs.readFile(path.join(root, "robots.txt"), "utf8");
const robotsContent = renderSiteTemplate(robotsTemplate, { "{{SITE_BASE}}": base }, "robots.txt");
await fs.writeFile(path.join(dist, "robots.txt"), robotsContent, "utf8");

const sharedPageInputs = [
  "scripts/build-site.mjs",
  "assets/site.css",
  "assets/site.js",
  "assets/design-system/dio-core.css",
  "assets/design-system/planner-typography.css",
  "assets/data/artifact-metadata.json",
  "assets/data/distribution-platforms.json",
  "assets/data/entity-registry.lock.json",
  "assets/data/entity-registry.snapshot.json",
  "assets/data/keyword-registry.snapshot.json",
  "assets/data/works-registry.snapshot.json",
  "assets/data/relations-registry.snapshot.json",
  "assets/branding/social-preview-v2.png"
];
const productLastmod = gitLastmod([...sharedPageInputs, "index.html"]);
const methodologyLastmod = gitLastmod([...sharedPageInputs, "methodology/index.html"]);
const demoLastmod = gitLastmod([...sharedPageInputs, "demo/index.html"]);

const sitemapTemplate = await fs.readFile(path.join(root, "sitemap.xml"), "utf8");
const sitemapContent = renderSiteTemplate(sitemapTemplate, {
  "{{PRODUCT_URL}}": productPageArtifact.url,
  "{{PRODUCT_LASTMOD}}": productLastmod,
  "{{METHODOLOGY_URL}}": methodologyPageArtifact.url,
  "{{METHODOLOGY_LASTMOD}}": methodologyLastmod,
  "{{DEMO_URL}}": demoPageArtifact.url,
  "{{DEMO_LASTMOD}}": demoLastmod
}, "sitemap.xml");
const sitemapEntries = [...sitemapContent.matchAll(/<url>([\s\S]*?)<\/url>/gu)];
const expectedSitemapEntries = [
  [productPageArtifact.url, productLastmod],
  [methodologyPageArtifact.url, methodologyLastmod],
  [demoPageArtifact.url, demoLastmod]
];
if (sitemapEntries.length !== expectedSitemapEntries.length) {
  throw new Error("Sitemap must contain exactly the three canonical public HTML pages.");
}
for (const [index, match] of sitemapEntries.entries()) {
  const loc = match[1].match(/<loc>([^<]+)<\/loc>/u)?.[1];
  const lastmod = match[1].match(/<lastmod>([^<]+)<\/lastmod>/u)?.[1];
  const [expectedUrl, expectedDate] = expectedSitemapEntries[index];
  if (loc !== expectedUrl || lastmod !== expectedDate) {
    throw new Error("Sitemap URL/lastmod mismatch for entry " + (index + 1) + ".");
  }
}
await fs.writeFile(path.join(dist, "sitemap.xml"), sitemapContent, "utf8");

for (const filename of ["llms.txt", "llms-full.txt"]) {
  const template = await fs.readFile(path.join(root, filename), "utf8");
  const rendered = renderSiteTemplate(template, { "{{SITE_BASE}}": base }, filename);
  await fs.writeFile(path.join(dist, filename), rendered, "utf8");
}

const requiredOutputs = [
  "index.html",
  "methodology/index.html",
  "demo/index.html",
  "assets/site.css",
  "assets/design-system/dio-core.css",
  "assets/design-system/planner-typography.css",
  "assets/site.js",
  "assets/data/distribution-platforms.json",
  "assets/data/artifact-metadata.json",
  "assets/data/keyword-registry.snapshot.json",
  "assets/data/works-registry.snapshot.json",
  "assets/data/relations-registry.snapshot.json",
  "assets/branding/agentic-entity-resolution-guardrail-planner-logo.svg",
  "assets/branding/agentic-entity-resolution-guardrail-planner-logo.png",
  "assets/branding/social-preview.png",
  "assets/branding/social-preview-v2.png",
  "assets/diagrams/investigation-workflow.svg",
  "demo-for-agensi/00-README.md",
  "demo-for-agensi/guardrail-spec.json",
  "robots.txt",
  "sitemap.xml",
  "llms.txt",
  "llms-full.txt"
];

for (const relativePath of requiredOutputs) {
  if (!(await exists(path.join(dist, relativePath)))) {
    throw new Error("Missing build output: " + relativePath);
  }
}

console.log("Static site built successfully.");
console.log("Available platforms: " + platforms.map((platform) => platform.name).join(", "));
console.log("Affiliate CTA placements: " + markerCount);
console.log("Fixed prices on website: none");

const logoPngPath = "assets/branding/agentic-entity-resolution-guardrail-planner-logo.png";
const logoPng = await fs.readFile(path.join(dist, logoPngPath));
validatePng(logoPng, 512, 512, logoPngPath);
const socialImage = await fs.readFile(path.join(dist, socialPreviewRelativePath));
validatePng(socialImage, 1200, 630, socialPreviewRelativePath);
const legacySocialImage = await fs.readFile(path.join(dist, legacySocialPreviewRelativePath));
validatePng(legacySocialImage, 1200, 630, legacySocialPreviewRelativePath);
await fs.mkdir(path.dirname(resolvedArtifactMetadataPath), { recursive: true });
const resolvedMetadata = {
  schema_version: "1.2.0",
  metadata_policy: {
    C0: "The complete canonical identity-invariant chunk is exported on every approved DIO/ODI object profile.",
    C1: "C1 is a global DIO reconstruction-environment candidate pool; each object explicitly selects only the environments it substantively covers.",
    other_chunks: "C2-C6 are selected according to the canonical approved profile for the specific work or derived artefact.",
    cross_object_keyword_inheritance: "disabled",
    citations: "Cited works remain separate objects with their own keyword profiles; citation does not transfer the cited work's keywords to the citing page."
  },
  registry_source: {
    repository: registrySource.repository,
    discovery: registrySource.registry_discovery,
    keyword_registry: {
      file: registrySource.file,
      fetched_from: keywordResource.fetched_from,
      registry_version: keywordRegistry.registry_version,
      registry_status: keywordRegistry.status,
      sha256: keywordRegistrySha256,
      chunk_order: keywordOrder
    },
    works_registry: {
      file: registrySource.works_file,
      fetched_from: worksResource.fetched_from,
      registry_version: worksRegistry.registry_version,
      registry_status: worksRegistry.status,
      sha256: worksRegistrySha256
    },
    relations_registry: {
      file: registrySource.relations_file,
      fetched_from: relationsResource.fetched_from,
      registry_version: relationsRegistry.registry_version,
      sha256: relationsRegistrySha256
    }
  },
  site: artifactMetadata.site,
  author: artifactMetadata.author,
  entity_registry: {
    repository: entityRegistryLock.registry_repository,
    version: entityRegistry.registry_version,
    commit: entityRegistryLock.registry_commit,
    snapshot_path: entityRegistryLock.snapshot_path,
    source_url: "https://raw.githubusercontent.com/" + entityRegistryLock.registry_repository + "/" + entityRegistryLock.registry_commit + "/" + entityRegistryLock.source_path
  },
  artifacts: resolvedArtifacts,
  referenced_work_profiles: referencedWorkProfiles,
  artifact_relations: artifactRelations,
  reference_relations: referenceRelations
};
await fs.writeFile(resolvedArtifactMetadataPath, JSON.stringify(resolvedMetadata, null, 2) + "\n", "utf8");
if (!(await exists(resolvedArtifactMetadataPath))) throw new Error("Resolved artifact metadata JSON was not generated.");

const websiteNode = {
  "@type": "WebSite",
  "@id": artifactMetadata.site.id,
  url: artifactMetadata.site.url,
  image: socialPreviewUrl,
  name: artifactMetadata.site.name,
  description: artifactMetadata.site.artifact_role,
  inLanguage: artifactMetadata.site.in_language,
  creator: { "@id": artifactMetadata.author.id },
  publisher: { "@id": artifactMetadata.author.id },
  additionalProperty: [
    { "@type": "PropertyValue", propertyID: "hosting", name: "Hosting", value: artifactMetadata.site.implementation.hosting },
    { "@type": "PropertyValue", propertyID: "buildRuntime", name: "Build runtime", value: artifactMetadata.site.implementation.build_runtime },
    { "@type": "PropertyValue", propertyID: "buildEntrypoint", name: "Build entrypoint", value: artifactMetadata.site.implementation.build_entrypoint },
    { "@type": "PropertyValue", propertyID: "ciCd", name: "CI/CD", value: artifactMetadata.site.implementation.ci_cd },
    { "@type": "PropertyValue", propertyID: "sourceRepository", name: "Source repository", value: artifactMetadata.site.implementation.source_repository }
  ]
};
const authorNode = {
  "@type": "Person",
  "@id": artifactMetadata.author.id,
  name: artifactMetadata.author.name,
  url: artifactMetadata.author.url,
  sameAs: artifactMetadata.author.same_as
};
const productArtifact = resolvedArtifacts.find((artifact) => artifact.id === "planner-product");
const productNode = {
  "@type": "SoftwareApplication",
  "@id": plannerIdentity["@id"],
  name: plannerIdentity.name,
  description: productArtifact.description,
  url: plannerIdentity.url,
  image: socialPreviewUrl,
  applicationCategory: "DeveloperApplication",
  applicationSubCategory: "Agent Skill — design-time entity-resolution planning",
  operatingSystem: "Compatible AI agent environment",
  softwareVersion: productArtifact.version,
  softwareRequirements: "A compatible AI agent environment that supports Agent Skills. The DIO/ODI Reference MCP connection is optional.",
  isAccessibleForFree: false,
  installUrl: productArtifact.distribution[0].url,
  featureList: productArtifact.features,
  creator: { "@id": artifactMetadata.author.id },
  mainEntityOfPage: { "@id": productArtifact.url + "#webpage" },
  about: productArtifact.about_concepts.map((id) => ({ "@id": id })),
  isBasedOn: productArtifact.based_on.map((item) => ({ "@id": canonicalWorkUriForIdentifier(item.id, "planner product isBasedOn") })),
  citation: productArtifact.citations.map((item) => ({ "@id": canonicalWorkUriForIdentifier(item.id, "planner product citations") })),
  subjectOf: [{ "@id": base + "/methodology/#webpage" }],
  workExample: [{ "@id": base + "/demo/#case-study" }],
  additionalProperty: [
    { "@type": "PropertyValue", propertyID: "artifactRole", name: "Artifact role", value: productArtifact.artifact_role },
    { "@type": "PropertyValue", propertyID: "lifecycleStatus", name: "Lifecycle status", value: productArtifact.lifecycle_status },
    { "@type": "PropertyValue", propertyID: "deliveryFormat", name: "Core delivery format", value: productArtifact.technologies.find((item) => item.name === "Agent Skill").name },
    { "@type": "PropertyValue", propertyID: "optionalIntegration", name: "Optional integration", value: "Model Context Protocol (MCP); public read-only DIO/ODI Reference MCP over Streamable HTTP" },
    { "@type": "PropertyValue", propertyID: "outputFormats", name: "Output formats", value: productArtifact.output_formats.join(", ") },
    { "@type": "PropertyValue", propertyID: "executionBoundary", name: "Execution boundary", value: productArtifact.limitations.join("; ") },
    { "@type": "PropertyValue", propertyID: "keywordProfile", name: "DIO/ODI keyword profile", value: productArtifact.keyword_profile_id }
  ]
};
const referenceNodes = new Map();
const referencedWorkById = new Map(referencedWorkProfiles.map((profile) => [profile.id, profile]));
function schemaTypeForWork(work) {
  if (work.type === "software") return "SoftwareSourceCode";
  if (work.type === "publication-preprint") return "ScholarlyArticle";
  if (work.type === "dataset") return "Dataset";
  if (work.type === "web-publication") return "WebPage";
  return "CreativeWork";
}
function licenseUriForWork(work) {
  if (work.license === "CC-BY-4.0") return "https://creativecommons.org/licenses/by/4.0/";
  if (work.license === "MIT") return "https://opensource.org/license/mit/";
  if (typeof work.license === "string" && /^https:\/\//i.test(work.license)) return work.license;
  return null;
}
function imageUriForWork(work) {
  if (!work.image) {
    if (work.type === "publication-preprint") {
      throw new Error(work.id + ": ScholarlyArticle is missing its canonical image URL in metadata/works.json.");
    }
    return null;
  }
  let imageUrl;
  try {
    imageUrl = new URL(work.image);
  } catch {
    throw new Error(work.id + ": invalid image URL in metadata/works.json.");
  }
  if (imageUrl.protocol !== "https:") {
    throw new Error(work.id + ": publication image URLs must use HTTPS.");
  }
  return imageUrl.href;
}
for (const profile of referencedWorkProfiles) {
  const work = workById.get(profile.id);
  const uri = canonicalWorkUri(work);
  if (!uri) continue;
  const parents = referenceRelations.filter((edge) => edge.subject === profile.id && edge.relation === "isDerivedFrom")
    .map((edge) => canonicalWorkUri(workById.get(edge.object))).filter(Boolean).map((id) => ({ "@id": id }));
  const isArticle = work.type === "publication-preprint";
  const image = imageUriForWork(work);
  const license = licenseUriForWork(work);
  const personReference = { "@id": artifactMetadata.author.id };
  referenceNodes.set(uri, {
    "@id": uri,
    "@type": schemaTypeForWork(work),
    name: work.title,
    ...(isArticle ? { headline: work.title, author: personReference } : {}),
    ...(image ? { image } : {}),
    ...(work.description ? { description: work.description } : {}),
    ...(work.publication_date ? { datePublished: work.publication_date } : {}),
    url: uri,
    creator: personReference,
    ...(license ? { license } : {}),
    keywords: profile.keywords,
    ...(parents.length ? { isBasedOn: parents } : {}),
    additionalProperty: [
      { "@type": "PropertyValue", propertyID: "registryWorkId", name: "DIO/ODI registry work ID", value: profile.id },
      { "@type": "PropertyValue", propertyID: "keywordProfile", name: "DIO/ODI keyword profile", value: profile.keyword_profile_id },
      { "@type": "PropertyValue", propertyID: "artifactType", name: "Artifact type", value: profile.artifact_type },
      { "@type": "PropertyValue", propertyID: "registryStatus", name: "Keyword profile status", value: work.keyword_profile_status }
    ]
  });
}
function canonicalWorkUri(work) {
  if (!work) return null;
  const candidate = work.arxiv?.concept_url || work.canonical_url || work.reference_model_concept_doi_url ||
    work.preferred_relation_identifier || work.current_version_doi || work.version_doi || work.concept_doi;
  if (!candidate) return null;
  return /^https?:\/\//i.test(candidate) ? candidate : "https://doi.org/" + candidate;
}
function canonicalWorkUriForIdentifier(identifier, context) {
  const workId = matchRegistryWork(identifier, context);
  const work = workId ? workById.get(workId) : null;
  return (work && canonicalWorkUri(work)) || identifier;
}
for (const artifact of resolvedArtifacts) {
  for (const item of [...(artifact.citations ?? []), ...(artifact.based_on ?? [])]) {
    const workId = matchRegistryWork(item.id, artifact.id + " JSON-LD");
    const workProfile = workId ? referencedWorkById.get(workId) : null;
    const work = workId ? workById.get(workId) : null;
    const referenceUri = (work && canonicalWorkUri(work)) || item.id;
    if (!referenceNodes.has(referenceUri)) {
      const itemType = work ? schemaTypeForWork(work) : (item.type || "CreativeWork");
      const isArticle = ["Article", "ScholarlyArticle", "NewsArticle", "BlogPosting", "TechArticle"].includes(itemType);
      if (isArticle && !work) {
        throw new Error("Cannot emit an Article node without canonical work-registry metadata: " + item.id);
      }
      const parentWorkIds = workId ? referenceRelations
        .filter((edge) => edge.subject === workId && edge.relation === "isDerivedFrom")
        .map((edge) => edge.object) : [];
      const isBasedOn = parentWorkIds.map((id) => canonicalWorkUri(workById.get(id))).filter(Boolean).map((id) => ({ "@id": id }));
      const image = work ? imageUriForWork(work) : null;
      const license = work ? licenseUriForWork(work) : null;
      const personReference = { "@id": artifactMetadata.author.id };
      referenceNodes.set(referenceUri, {
        "@id": referenceUri,
        "@type": itemType,
        name: item.name || work?.title,
        ...(isArticle ? { headline: work.title, author: personReference } : {}),
        ...(image ? { image } : {}),
        ...(work?.description ? { description: work.description } : {}),
        ...(work?.publication_date ? { datePublished: work.publication_date } : {}),
        url: referenceUri,
        ...(work ? { creator: personReference } : {}),
        ...(license ? { license } : {}),
        ...(workProfile ? { keywords: workProfile.keywords } : {}),
        ...(isBasedOn.length ? { isBasedOn } : {}),
        ...(workId ? {
          additionalProperty: [
            { "@type": "PropertyValue", propertyID: "registryWorkId", name: "DIO/ODI registry work ID", value: workId },
            { "@type": "PropertyValue", propertyID: "keywordProfile", name: "DIO/ODI keyword profile", value: workProfile?.keyword_profile_id || work.keyword_profile || "unprofiled" },
            { "@type": "PropertyValue", propertyID: "artifactType", name: "Artifact type", value: work.type }
          ]
        } : {})
      });
    }
  }
}
const graphFor = (artifact) => {
  const pageId = artifact.url + "#webpage";
  const isDemo = artifact.id === "planner-demo";
  const isProduct = artifact.id === "planner-product";
  const pageNode = {
    "@type": isDemo ? ["WebPage", "TechArticle"] : "WebPage",
    "@id": pageId,
    url: artifact.url,
    image: socialPreviewUrl,
    name: artifact.name,
    ...(artifact.headline ? { headline: artifact.headline } : {}),
    description: artifact.description,
    inLanguage: "en",
    isPartOf: { "@id": artifactMetadata.site.id },
    creator: { "@id": artifactMetadata.author.id },
    ...(isDemo ? {
      headline: artifact.name,
      author: { "@id": artifactMetadata.author.id },
      image: socialPreviewUrl
    } : {}),
    keywords: artifact.keywords,
    about: artifact.about_concepts.map((id) => ({ "@id": id })),
    citation: (artifact.citations ?? []).map((item) => ({ "@id": canonicalWorkUriForIdentifier(item.id, artifact.id + " citations") })),
    isBasedOn: (artifact.based_on ?? []).map((item) => ({ "@id": canonicalWorkUriForIdentifier(item.id, artifact.id + " isBasedOn") })),
    mentions: (artifact.technology_work_ids ?? []).map((id) => canonicalWorkUri(workById.get(id))).filter(Boolean).map((id) => ({ "@id": id })),
    additionalProperty: [
      { "@type": "PropertyValue", propertyID: "artifactRole", name: "Artifact role", value: artifact.artifact_role },
      { "@type": "PropertyValue", propertyID: "lifecycleStatus", name: "Lifecycle status", value: artifact.lifecycle_status },
      { "@type": "PropertyValue", propertyID: "keywordProfile", name: "DIO/ODI keyword profile", value: artifact.keyword_profile_id },
      { "@type": "PropertyValue", propertyID: "keywordRegistryVersion", name: "Keyword registry version", value: keywordRegistry.registry_version },
      { "@type": "PropertyValue", propertyID: "keywordRegistrySha256", name: "Keyword registry SHA-256", value: keywordRegistrySha256 },
      { "@type": "PropertyValue", propertyID: "keywordInheritance", name: "Cross-object keyword inheritance", value: artifact.keyword_inheritance },
      ...(artifact.technologies ?? []).map((technology) => ({
        "@type": "PropertyValue",
        propertyID: "technology",
        name: technology.name,
        value: [technology.role, technology.status, technology.endpoint, technology.transport, technology.formats?.join(", ")].filter(Boolean).join("; ")
      })),
      ...(artifact.output_formats ?? []).map((format) => ({
        "@type": "PropertyValue", propertyID: "outputFormat", name: "Output format", value: format
      }))
    ]
  };
  if (isProduct) pageNode.mainEntity = { "@id": productArtifact.url + "#software" };
  else if (isDemo) pageNode.mainEntity = { "@id": artifact.url + "#case-study" };
  else pageNode.about.push({ "@id": productArtifact.url + "#software" });

  const extraNodes = [];
  if (isDemo) {
    extraNodes.push({
      "@type": "TechArticle",
      "@id": artifact.url + "#case-study",
      name: artifact.name,
      headline: artifact.name,
      description: artifact.description,
      author: { "@id": artifactMetadata.author.id },
      image: socialPreviewUrl,
      url: artifact.url,
      version: artifact.generated_with.version,
      isBasedOn: artifact.based_on.map((item) => ({ "@id": canonicalWorkUriForIdentifier(item.id, artifact.id + " case-study isBasedOn") })),
      about: artifact.about_concepts.map((id) => ({ "@id": id })),
      encodingFormat: artifact.output_formats,
      hasPart: artifact.deliverables.map((item) => ({
        "@type": "CreativeWork",
        "@id": artifact.url + "#" + item.id,
        name: item.name,
        url: base + "/" + item.path,
        encodingFormat: item.format
      })),
      additionalProperty: [
        { "@type": "PropertyValue", propertyID: "generatedWith", name: "Generating Skill version", value: artifact.generated_with.version },
        { "@type": "PropertyValue", propertyID: "referenceMode", name: "Reference mode", value: artifact.reference_run.mode },
        { "@type": "PropertyValue", propertyID: "referenceStack", name: "Reference stack", value: "DIO/ODI MCP " + artifact.reference_run.mcp_server + "; Reference Model " + artifact.reference_run.reference_model_version + "; Reference Vocabulary " + artifact.reference_run.reference_vocabulary_version + "; Agentic ER mapping " + artifact.reference_run.agentic_er_mapping_version },
        { "@type": "PropertyValue", propertyID: "implementationReady", name: "Implementation readiness", value: String(artifact.validation.implementation_ready) },
        { "@type": "PropertyValue", propertyID: "proposedTests", name: "Proposed test scenarios (not executed)", value: String(artifact.validation.proposed_test_scenarios) },
        { "@type": "PropertyValue", propertyID: "blockingCustomerDecisions", name: "Blocking customer decisions", value: String(artifact.validation.customer_decisions_blocking) }
      ]
    });
  }
  return {
    "@context": "https://schema.org",
    "@graph": [websiteNode, authorNode, productNode, pageNode, ...extraNodes, ...referenceNodes.values()]
  };
};

for (const artifact of resolvedArtifacts) {
  const target = path.join(dist, artifact.page);
  let pageHtml = await fs.readFile(target, "utf8");
  const keywordMarker = "<!-- DIO_KEYWORD_METADATA -->";
  const structuredMarker = "<!-- ARTIFACT_STRUCTURED_DATA -->";
  if (pageHtml.split(keywordMarker).length - 1 !== 1) throw new Error("Expected exactly one DIO keyword metadata marker in " + artifact.page);
  if (pageHtml.split(structuredMarker).length - 1 !== 1) throw new Error("Expected exactly one structured-data marker in " + artifact.page);
  const keywordMarkup = [
    "<!-- Generated from the canonical DIO/ODI keyword registry; do not edit manually. -->",
    '<meta name="keywords" content="' + escapeHtml(artifact.keywords.join(", ")) + '">',
    '<meta name="dio-odi-keyword-profile" content="' + escapeHtml(artifact.keyword_profile_id) + '">',
    '<meta name="dio-odi-keyword-registry-version" content="' + escapeHtml(keywordRegistry.registry_version) + '">',
    '<meta name="dio-odi-keyword-registry-sha256" content="' + keywordRegistrySha256 + '">'
  ].join("\n  ");
  const jsonLd = "<script type=\"application/ld+json\">\n" +
    JSON.stringify(graphFor(artifact), null, 2).replaceAll("<", "\\u003c") +
    "\n</script>";
  pageHtml = pageHtml.replace(keywordMarker, keywordMarkup).replace(structuredMarker, jsonLd);
  const expectedKeywords = artifact.keywords.join(", ");
  const keywordMatch = pageHtml.match(/<meta name="keywords" content="([^"]*)">/);
  if (!keywordMatch || keywordMatch[1] !== expectedKeywords) throw new Error("Generated keyword sequence mismatch in " + artifact.page);
  if (!pageHtml.includes('<meta name="dio-odi-keyword-profile" content="' + artifact.keyword_profile_id + '">')) throw new Error("Missing object-specific keyword profile in " + artifact.page);
  const jsonLdOpen = '<script type="application/ld+json">';
  const jsonLdStart = pageHtml.indexOf(jsonLdOpen);
  const jsonLdEnd = pageHtml.indexOf("</script>", jsonLdStart);
  if (jsonLdStart < 0 || jsonLdEnd < 0) throw new Error("Missing JSON-LD output in " + artifact.page);
  const structured = JSON.parse(pageHtml.slice(jsonLdStart + jsonLdOpen.length, jsonLdEnd).trim());
  const graph = structured["@graph"];
  if (!Array.isArray(graph)) throw new Error("Expected a JSON-LD @graph in " + artifact.page);
  const schemaTypesForNode = (node) => Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
  const articleNodes = graph.filter((node) =>
    schemaTypesForNode(node).some((type) => ["Article", "ScholarlyArticle", "NewsArticle", "BlogPosting", "TechArticle"].includes(type))
  );
  for (const article of articleNodes) {
    const articleImage = typeof article.image === "string" ? article.image : article.image?.url || article.image?.contentUrl;
    let parsedImage;
    try { parsedImage = new URL(articleImage); } catch {
      throw new Error("Article image must be a valid URL in " + artifact.page + ": " + (article["@id"] || "unknown article"));
    }
    if (!article.headline?.trim() || article.author?.["@id"] !== artifactMetadata.author.id || parsedImage.protocol !== "https:") {
      throw new Error("Article JSON-LD requires headline, the canonical Person author and an HTTPS image in " + artifact.page + ": " + (article["@id"] || "unknown article"));
    }
  }
  const datasetNodes = graph.filter((node) => schemaTypesForNode(node).includes("Dataset"));
  for (const dataset of datasetNodes) {
    if (!dataset.name?.trim() || !dataset.description?.trim() || dataset.creator?.["@id"] !== artifactMetadata.author.id ||
        typeof dataset.license !== "string" || !dataset.license.startsWith("https://")) {
      throw new Error("Dataset JSON-LD requires name, description, canonical creator and license URL in " + artifact.page + ": " + (dataset["@id"] || "unknown dataset"));
    }
  }
  const personNode = graph.find((node) => node["@id"] === artifactMetadata.author.id);
  if (!personNode || personNode.name !== personIdentity.name || personNode.url !== personIdentity.url ||
      JSON.stringify(personNode.sameAs ?? []) !== JSON.stringify(personIdentity.sameAs ?? [])) {
    throw new Error("Person identity must match the pinned Entity Registry in " + artifact.page);
  }
  const softwareNode = graph.find((node) => node["@id"] === productArtifact.url + "#software");
  if (!softwareNode || softwareNode["@type"] !== "SoftwareApplication" || softwareNode.mainEntityOfPage?.["@id"] !== productArtifact.url + "#webpage") {
    throw new Error("Missing canonical Planner SoftwareApplication → WebPage relationship in " + artifact.page);
  }
  const pageNode = graph.find((node) => node["@id"] === artifact.url + "#webpage");
  const websiteNodeInGraph = graph.find((node) => node["@id"] === artifactMetadata.site.id);
  if (!pageNode || pageNode.isPartOf?.["@id"] !== artifactMetadata.site.id) {
    throw new Error("Missing page → Planner WebSite relationship in " + artifact.page);
  }
  if (websiteNodeInGraph?.image !== socialPreviewUrl || softwareNode.image !== socialPreviewUrl || pageNode.image !== socialPreviewUrl) {
    throw new Error("WebSite, SoftwareApplication and WebPage must reference the canonical 1200x630 social preview in " + artifact.page);
  }
  const legacyProductIds = graph.filter((node) => node["@id"] === productArtifact.url + "#product").map((node) => node["@id"]);
  if (legacyProductIds.length) {
    throw new Error("Deprecated Planner product identifier remains in " + artifact.page + ": " + legacyProductIds.join(", "));
  }
  for (const marker of [
    '<link rel="canonical" href="' + artifact.url + '">',
    '<link rel="ard" type="application/json" href="https://apps.danielberanek.cz/.well-known/ard.json">',
    '<link rel="sitemap" type="application/xml" href="' + sitemapUrl + '">',
    '<link rel="alternate" type="text/plain" href="' + llmsUrl + '" title="LLM-readable overview">',
    '<meta property="og:url" content="' + artifact.url + '">',
    '<meta property="og:image" content="' + socialPreviewUrl + '">',
    '<meta property="og:image:secure_url" content="' + socialPreviewUrl + '">',
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    '<meta property="og:image:type" content="image/png">',
    '<meta property="og:image:alt" content="Agentic Entity Resolution Guardrail Planner social preview with four stages: scope, evidence, authority and commit.">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:image" content="' + socialPreviewUrl + '">',
    '<meta name="twitter:image:alt" content="Agentic Entity Resolution Guardrail Planner social preview with four stages: scope, evidence, authority and commit.">',
    '<link rel="alternate" type="application/json" href="' + resolvedArtifactMetadataUrl + '" title="Machine-readable artifact metadata">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">'
  ]) if (!pageHtml.includes(marker)) throw new Error("Missing required URL/social metadata marker in " + artifact.page + ": " + marker);
  await fs.writeFile(target, pageHtml, "utf8");
}
const legacyPublicBase = "https://dan-beranek.github.io/agentic-entity-resolution-guardrail-planner";
for (const relativePath of [
  "index.html",
  "methodology/index.html",
  "demo/index.html",
  "robots.txt",
  "sitemap.xml",
  "llms.txt",
  "llms-full.txt",
  "assets/data/artifact-metadata.json",
  "assets/data/resolved-artifact-metadata.json"
]) {
  const generatedContent = await fs.readFile(path.join(dist, relativePath), "utf8");
  if (generatedContent.includes(legacyPublicBase)) {
    throw new Error("Legacy public URL remains in generated output: " + relativePath);
  }
}
console.log("URL metadata: canonical, Open Graph, Twitter, JSON-LD, robots, sitemap and LLM context derived from artifact-metadata.json.");
console.log("Social preview: 1200x630 PNG, referenced by Open Graph and Twitter metadata on all pages.");
console.log("DIO/ODI Keywords: " + resolvedArtifacts.map((artifact) => artifact.keyword_profile_id + "=" + artifact.keywords.length).join("; ") + " (registry " + keywordRegistry.registry_version + ").");
console.log("Referenced DIO/ODI work profiles: " + referencedWorkProfiles.length + "; artefact relations: " + artifactRelations.length + "; work relations: " + referenceRelations.length + ".");
console.log("Machine-readable artifact metadata: assets/data/resolved-artifact-metadata.json.");
console.log("Output directory: " + dist);
