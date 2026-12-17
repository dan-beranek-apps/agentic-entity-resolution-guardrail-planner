# Agentic Entity Resolution Guardrail Planner

**A confident entity match is not permission to merge.**

Agentic Entity Resolution Guardrail Planner is a design-time Agent Skill for engineering teams working with agentic entity-resolution workflows. It does not simply ask an agent to propose a MERGE, SPLIT or UNMERGE. It investigates the proposed workflow from multiple angles before producing a reviewable recommendation and a structured engineering plan.

The investigation covers operation scope, entity context, evidence and provenance, conflicting attributes, authorization, downstream impact, commit boundaries, failure modes, recovery paths, validation scenarios and open gaps.

## Homepage identity

The product landing page follows the shared [DIO/ODI Project Landing-Page Identity and H1 Guidance](https://github.com/dan-beranek/dio-odi-reference-model/blob/main/docs/project-landing-page-identity-and-h1-guidance.md). The product name leads the H1 in this implementation, but that is a local editorial choice rather than a required template for every page or project. CI checks the authored headline against its generated representations; it does not attempt to infer identity with a substring rule.

## Product frontend

The public product website is built as a static site and published through GitHub Pages:

- Product overview: https://apps.danielberanek.cz/agentic-entity-resolution-guardrail-planner/
- Methodology and DIO/ODI research background: https://apps.danielberanek.cz/agentic-entity-resolution-guardrail-planner/methodology/
- Extended machine-readable context: https://apps.danielberanek.cz/agentic-entity-resolution-guardrail-planner/llms-full.txt
- Synthetic CRM demonstration: https://apps.danielberanek.cz/agentic-entity-resolution-guardrail-planner/demo/
- Social preview image: `assets/branding/social-preview.png` (1200 × 630 PNG), referenced by Open Graph and Twitter metadata on all three public pages.

The website is written in English. It deliberately does not display a fixed product price; current commercial terms remain on the distribution platform. The main navigation links to the standalone DIO/ODI methodology page; research publications are displayed as bibliographic references rather than feature cards.

### Distribution links and affiliate attribution

All purchase CTAs are generated from assets/data/distribution-platforms.json. The Agensi entry uses the author's affiliate route:

https://www.agensi.io/r/DANIELBERANEK?to=/skills/agentic-entity-resolution-guardrail-planner

**Never add a direct Agensi Skill URL as a purchase link.** Add another distribution platform by adding an object to the platforms array in assets/data/distribution-platforms.json. Available platform entries are rendered automatically at every purchase CTA placement. The configuration includes an explicit planned placeholder for another platform. Replace its ID, name and URL with that platform's affiliate URL, keep affiliate set to true, and change availability to available. The build script validates the Agensi affiliate route, affiliate link attributes, insertion points and the absence of fixed prices.

### Build locally

Requirements: Node.js 22 or later. No external packages are required. Run node scripts/build-site.mjs from the repository root.

The generated static site is written to dist/. The build validates the distribution-platform configuration, CTA insertion points, affiliate route, absence of fixed prices, the 1200 × 630 social preview and page metadata. Each public page has its own approved DIO/ODI semantic profile. The build fetches the canonical keyword registry (`metadata/keywords.json`) from the DIO/ODI Reference Model repository, accepts canonical-approved updates within the compatible 2.x registry series from minimum v2.7.0, resolves each page's profile into the full ordered sequence, and generates both its `meta keywords` field and JSON-LD. C0 remains invariant; C1 is selected per artefact from the global environment candidate pool. Object roles, technologies, versions, lineage and resolved keyword sequences are published together in `assets/data/resolved-artifact-metadata.json`, which records the exact registry version and SHA-256. A local v2.7.0 keyword snapshot is used only if the canonical source cannot be reached; major-version changes stop the build pending compatibility review. The same manifest resolves cited publications and supporting software against the DIO/ODI works and relations registries, so each referenced paper retains its own keyword profile instead of donating its terms to the page that cites it.

## Product scope

The Planner is designed for agentic entity-resolution workflows that materially change persistent entity identity or identity-bearing relationships: MERGE, SPLIT, UNMERGE and supported identity-changing OTHER operations.

It examines supplied context and reference material, identifies evidence requirements and conflicts, investigates authority and downstream effects, designs proposed commit-boundary controls, and records failure, recovery, validation and unresolved-gap requirements.

> **Design-time planning only.** The Planner does not execute a mutation, authorize a live operation, write to a customer system, deploy a runtime guard or guarantee safe production behaviour. The customer's application must implement, review and test the resulting controls.

## What it produces

A structured engineering handoff: operation scope, guardrail specification, evidence requirements, commit-boundary design, implementation blueprint, validation scenarios, assumptions and gaps, and a machine-readable JSON plan.

## Public synthetic example

The demo-for-agensi/ directory contains the nine canonical planning deliverables generated by Skill v0.4.2 in a reference-backed synthetic CRM MERGE run.

The example is explicitly marked `not_implementation_ready`. It contains 12 proposed controls, 31 customer-operation test scenarios and three proposed Planner-level checks; none of the tests or Planner checks was executed. Eight customer decisions (GAP-01 to GAP-08) remain blocking. Draft 2020-12 JSON Schema and format validation were not run in the original generation environment. All names and identifiers are synthetic.

On the supplied descriptions, identity continuity between CRM-ACCT-2097 and CRM-ACCT-1042 is supported: both records are described as carrying registry ID FIC-REG-004821, with a legal-name change effective 2024-04-01. The Planner did not independently verify the underlying source documents, and the evidence is not yet authorization-eligible. Commit status is HOLD; the sample does not execute or authorize a merge.

## Reference dependency

Reference-backed mode can use the public, read-only DIO/ODI Reference MCP:

- Endpoint: https://mcp.danielberanek.cz/mcp
- Transport: Streamable HTTP
- The buyer connects the endpoint separately in a compatible agent or client.
- The MCP provides reference material; it does not receive customer records, inspect customer application state or authorize customer writes.
- The related Agentic ER architecture mapping formalizes the paper's conceptual and functional relations: https://vocab.danielberanek.cz/mappings/agentic-er-architecture/. It is a research/reference artefact, not an implementation of runtime controls.

The design approach is informed by the conceptual paper Constraining the Commit Boundary: A DIO/ODI-Informed Authorization Guardrail for Agentic Entity Resolution (https://arxiv.org/abs/2610.37407). Buyers do not need prior knowledge of DIO/ODI.

## Source and licensing

This repository contains the public product overview, website source and demonstration outputs. It does not contain the paid Skill source, its internal references, templates or build system. No open-source licence is granted to the proprietary Skill by publication of this repository. The demonstration documents remain subject to the rights and terms stated by their author; do not assume a permissive licence.

## Repository structure

- assets/branding/ — product logo.
- assets/diagrams/ — product workflow diagrams.
- assets/data/distribution-platforms.json — central distribution and affiliate-link configuration.
- assets/data/artifact-metadata.json — object identities, roles, versions, technologies and typed relations for the three public artefacts.
- assets/data/keyword-registry.snapshot.json — offline fallback for the canonical DIO/ODI keyword registry.
- assets/data/works-registry.snapshot.json and assets/data/relations-registry.snapshot.json — offline snapshots of the canonical work and lineage registries.
- assets/data/resolved-artifact-metadata.json — generated page-specific keyword projections and machine-readable artefact metadata.
- assets/site.css and assets/site.js — frontend styling and behaviour.
- demo/ — curated overview of the synthetic example.
- demo-for-agensi/ — original planning deliverables.
- scripts/build-site.mjs — static build and publication checks.
- scripts/generate-social-preview.py — deterministic 1200×630 social preview PNG generation.
- .github/workflows/pages.yml — GitHub Pages build and deployment.



## Machine-readable discovery

The product pages advertise the Apps-domain ARD manifest at https://apps.danielberanek.cz/.well-known/ard.json, the canonical DIO/ODI AI Catalog at https://vocab.danielberanek.cz/.well-known/ai-catalog.json, the product sitemap and the short LLM context. The sitemap's per-page lastmod values are derived from Git history by the build and are checked before the Pages artifact is uploaded.

## Canonical product identity

**Agentic Entity Resolution Guardrail Planner** is the single canonical product name. Its technical identifier is agentic-entity-resolution-guardrail-planner.
