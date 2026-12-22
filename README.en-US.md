# dsc-provider-switch

[简体中文](README.md) | [English]

dsc-provider-switch is a dsc plugin that picks a provider endpoint for every model capability along capability dimensions: the plugin ships three built-in endpoint descriptors, registers them with the host through `context.provider.registerSource` on activation, and provides two `context.provider.run` wrappers for its own calls, one for text generation and one for model listing. Each descriptor declares which model capabilities the endpoint supports (text generation, system prompt, thinking, vision input and so on), endpoints slot in by capability dimension, and the two wrappers pass the resolved target endpoint id as `sourceId` to the host for execution. The plugin also requests `settings:locale` and `settings:surface`: activation reads the host locale to choose the settings field labels and declares the settings surface through `settings:surface`, where the preferred provider endpoint, endpoint toggles, API keys and custom compatible-endpoint base URLs are all filled in on the host settings page. It also requests `ui:slot` and registers a read-only provider endpoint status page in system settings that shows only non-secret settings and host acceptance observed during this activation, never reading or displaying API keys.

The documentation index lives in [docs/README.md](docs/README.md); the settled mechanics and their rationale are recorded in [docs/design/provider-sources.md](docs/design/provider-sources.md) (Chinese).

## Positioning

| Item | Description |
|:---:|:---:|
| Audience | dsc users and hosts that need to pick a provider endpoint per model capability |
| Registration | The manifest requests `provider:source`, `provider:run`, `settings:locale`, `settings:surface` and `ui:slot`. On activation the plugin registers the built-in endpoint descriptors with the host via `context.provider.registerSource`, reads the host locale, and registers the matching-language settings field descriptors via `settings:surface` for the host settings page; custom endpoints are declared from settings values and re-registered or unregistered when settings change; it also registers a read-only provider endpoint status page (`provider-endpoint-status`) in `settings.page`, with old-host rejection only logged |
| Wrappers | `runTextGenerate` and `runModelsList`, which validate a protocol-agnostic request against the descriptor, apply the preferred endpoint setting and filter endpoints disabled in settings, and hand the payload together with the resolved target endpoint id as `sourceId` to `context.provider.run`; implicit targets fall back to the next candidate only when the host rejects that `sourceId` with `capability-unavailable`, while an explicit descriptor never falls back |
| Not done | Never rewrites any host conversation request; never reads, stores or passes any credentials; never bypasses the host to issue requests |

## Built-in endpoints

The three built-in descriptors are ordered by priority, and the order is the registration order at activation; the JSON copies live under [schemas/examples/](schemas/examples/), and tests assert that the in-memory objects match the copies verbatim so neither side can drift.

| Order | id | Dialect | Base URL | Chat path | Capabilities |
|:---:|:---:|:---:|:---:|:---:|:---:|
| 1 | `deepseek-anthropic` | `anthropic-compatible` | `https://api.deepseek.com` | `/anthropic/v1/messages` | 3 |
| 2 | `openai` | `openai-compatible` | `https://api.openai.com/v1` | `/chat/completions` | 5 |
| 3 | `anthropic` | `anthropic-compatible` | `https://api.anthropic.com` | `/v1/messages` | 7 |

Capability coverage declared by the three endpoints:

| Capability | deepseek-anthropic | openai | anthropic |
|:---:|:---:|:---:|:---:|
| `text:generate` text generation | yes | yes | yes, `max_tokens` required |
| `prompt:system` system prompt | yes, top-level field | yes, `system` message | yes, top-level field |
| `reasoning:think` thinking | yes, `type-toggle` | yes, `effort-level` | yes, `type-toggle` with thinking budget |
| `vision:image` image input | no | yes | yes, base64, URL and file-id |
| `document:read` document input | no | no | yes, base64 and file-id |
| `tool:web-search` web search | no | yes, request-side tool | yes, server tool |
| `tool:read-url` URL reading | no | no | yes, server tool |

Sections 2 and 3 of [docs/design/provider-sources.md](docs/design/provider-sources.md) (Chinese) explain why DeepSeek uses the `anthropic-compatible` dialect and how dialects map to engine descriptors. The table above lists the capability coverage declared by the endpoint descriptors; the engine execution layer executes only `text.generate` and `models.list`, dispatching by `format` between the `anthropic-messages` and `openai-chat` routes. For `openai-chat`, `text.generate` uses streaming Chat Completions (`system` becomes the first system message, messages are converted by role, `temperature`/`top_p`/`max_tokens`/`stop` are sent only when given, and the stream returns `delta.content` as text and `reasoning_content`/`reasoning` as thinking with `finish_reason` mapped), while `models.list` uses GET on the models endpoint (the built-in `openai` endpoint uses `/v1/models`) with Bearer authentication. Current limitations: `openai-chat` does not support `image`/`document` file blocks (`fileId`, rejected as `unsupported`), does not send `tools` or parse incremental `tool_calls`, ignores and does not send provider-specific `thinking`/`search`/`title` request fields, and has no `reasoning_effort` or `stream_options`. The host's current coverage uses offline fetch stubs, so real-endpoint end-to-end behavior is not verified; see sections 2.3 and 6 of the design document for the remaining limitations and gaps.

## Usage

- **Read-only provider endpoint status page.** System settings → Plugins → "Provider endpoint status" (`settings.page`, id `provider-endpoint-status`, order 100) shows the non-secret settings visible to this plugin and host registration results observed during this activation: the preference setting, this plugin's current default candidate, enablement of the three built-in endpoints, whether each custom endpoint baseUrl is set, whether plugin structural validation passed, and whether the host accepted it. The page uses declarative text/list blocks only, never displays API keys or checks whether a key is configured, does not show the raw custom baseUrl, and states that the preference applies only to this plugin's candidates, not to host main chat or other plugins. The host rebuilds the descriptor from current non-secret settings through `onSlotData` when entering or refreshing the page; old hosts without `ui`, `registerSlot` or `onSlotData`, or hosts rejecting registration, are only logged and do not block provider functionality.
- **Endpoints register automatically after installation.** Activation registers the three endpoints in the built-in order; declaring makes no network request. The plugin never sees credentials — keys are read by the engine only at execution time.
- **Configure on the host settings page.** Installed plugin list → click the plugin name to open its detail page → the host renders the form from the descriptor. Settings field labels follow the host locale, read through `settings:locale` at activation: an `en-US` host gets English labels, while any other value, a missing method or a failed read falls back to Chinese (failures only write the plugin log). The language is fixed for that activation, so reactivate after switching the host language. The descriptor has 11 fields. The first is the "Preferred provider endpoint" select: `auto` by default (built-in priority), or `deepseek-anthropic` (DeepSeek (Anthropic format)), `openai` (OpenAI), `anthropic` (Anthropic), `custom-openai` (Custom OpenAI-compatible), `custom-anthropic` (Custom Anthropic-compatible). The preference only applies within this plugin's candidates: a disabled preferred endpoint, an unconfigured custom endpoint, an invalid baseUrl, an endpoint the host refuses to register, or a failed read falls back to the first candidate, and the setting does not constrain other host callers. Even when a custom endpoint passes the plugin's structural validation, it becomes a candidate only after the host actually accepts its registration: a baseUrl rejected by host URL policy (for example non-loopback http with `allowLanHttp=false` by default, or an address with embedded credentials) is never selected. Each built-in endpoint gets an enable toggle and an API Key input; each custom endpoint gets an optional baseUrl input and an API Key input, and an empty baseUrl registers no custom endpoint. API keys are write-only, and whether a key is configured is known to the host alone. The `sourceCredential` mapping on secret fields makes the host store each built-in key as a source credential for its fixed base URL, and each custom key for the base URL currently in effect in its baseUrl field; after saving, the engine reads the same credential by endpoint id and normalized ba... (line truncated to 2000 chars)
- **Two wrappers for callers.** `runTextGenerate` validates parameter declarations, value ranges and capability support before assembling the payload, and throws a `SourceAssemblyError` with a `code` on failure; before every run it re-reads the settings, applies the preferred endpoint and filters disabled endpoints (the host now provides `settings.onChange`, which the plugin uses to refresh custom endpoint declarations; enable filtering and the preference still re-read settings before every run and do not depend on callback delivery) and refuses a disabled endpoint with `endpoint-disabled` without issuing a request or spending quota. `runModelsList` collapses the model list into an array of model ids. Both wrappers pass the endpoint id resolved by `resolveTargetDescriptor` as `options.sourceId` to `context.provider.run`: without an explicit descriptor, candidates are the enabled built-in endpoints (in built-in priority order) followed by custom endpoints the host has accepted at registration, and the preferred endpoint is chosen when it is among those candidates; `auto`, a failed or unknown preference, a disabled preferred endpoint, or an unconfigured, invalid or host-rejected custom endpoint falls back to the first candidate, so the default is `deepseek-anthropic`; an explicit descriptor keeps its id and original enable rules and is not overridden by the preference or rewritten by the accepted set (an explicit custom descriptor the host has not registered may still fail at execution time in the host). When the host receives no `sourceId`, it still takes the first endpoint for that capability in the registry. Without an explicit descriptor, both wrappers try the ordered candidates in turn: for each candidate they assemble the payload against that candidate's own descriptor (`runModelsList` runs directly), then call `context.provider.run` with that candidate's id as `options.sourceId`; only when the host throws `PluginProviderRunError` with `code` equal to `capabilit... (line truncated to 2000 chars)
- **Registration timing of custom endpoints.** Custom endpoints are registered from settings values on activation. When the host provides `settings.onChange`, the plugin subscribes during activation; on each settings change it re-reads `readEndpointState`, calls `registerSource` again for every custom endpoint that should currently exist (the host replaces this plugin's old declaration for the same id with the new baseUrl definition), and counts only non-throwing calls as accepted candidates. If re-registration is rejected by the host and that id was previously accepted, the plugin attempts `unregisterSource` to revoke the old declaration and removes the id from the candidates; when the host has no such method or revocation fails, it only logs the failure and keeps the id for a later revocation retry without selecting it. It also calls `unregisterSource` for previously registered custom ids that no longer exist. Subscription failures and callback errors only write the plugin log; if settings cannot be read, existing declarations are kept. Built-in enable toggles affect execution filtering only, not registration. This plugin-wide preferred endpoint only governs the two wrappers of this plugin; the host now restricts an explicit `sourceId` to the caller that currently effectively owns the endpoint, rejecting other callers with `capability-unavailable` without reading credentials or executing; host-level global default endpoint selection remains an open gap; see section 6 of [docs/design/provider-sources.md](docs/design/provider-sources.md) (Chinese). Changing the host-wide "allow LAN http provider endpoints" switch does not make the plugin re-read settings or re-register endpoints; after toggling it, change this plugin's settings again or reactivate the plugin to retry rejected custom endpoints or realign accepted state with host policy.

## Repository layout

```text
dsc-provider-switch/
├── .env.example              # local integration address template
├── .gitattributes            # unified LF across the repository
├── .gitignore
├── .npmrc
├── COPYRIGHT                 # copyright notice
├── LICENSE
├── README.md                 # Chinese main text for developers
├── README.en-US.md           # English version, maintained in sync with README.md
├── build.mjs                 # build entry: bundling and meta self-validation
├── package.json              # project metadata, the data source of meta.json
├── pnpm-workspace.yaml       # pnpm 12 build-script allowlist
├── tsconfig.json
├── docs/
│   ├── README.md             # documentation index
│   ├── implementation-status.md # implementation status and unverified boundaries
│   ├── spec.md               # source descriptor specification
│   ├── doubao-ark-research.md # Doubao provider research
│   ├── schema-audit-report.md # draft audit findings
│   ├── draft-source-descriptor.json # draft source descriptor sample
│   ├── source-descriptor.schema.draft.json # draft source descriptor schema
│   └── design/
│       └── provider-sources.md # provider design: dialects, registration, wrappers and gaps
├── schemas/                  # schemas and samples for source descriptors, manifest and runtime meta
├── scripts/
│   ├── test/
│   │   ├── ts-hooks.mjs      # loader hook so tests import .ts sources directly
│   │   ├── sources.test.ts   # tests for built-in descriptors, conversion and wrappers
│   │   ├── settings.test.ts  # tests for the settings surface, enable filtering and missing-key handling
│   │   ├── manifest.test.ts  # manifest version, capability and slot allowlist tests
│   │   └── slots.test.ts     # alpha.4 status page slot, locale and legacy-host tests
│   └── validate-specs.mjs    # zero-dependency spec validation script
├── specs/                    # spec copies: runtime spec, development spec and version info
└── src/
    ├── index.ts              # activate and deactivate entry; registers built-in endpoints and declares the settings surface on activation
    ├── manifest.ts           # runtime manifest
    ├── types.ts              # contract types
    ├── slots/
    │   └── status-page.ts    # read-only provider endpoint status page (settings.page)
    └── sources/
        ├── descriptor.ts     # dialect descriptor to engine CoreSourceDescriptor
        ├── register.ts       # built-in endpoint registration
        ├── run.ts            # the two wrappers for text generation and model listing
        ├── settings.ts       # settings surface: field descriptors, enable state and custom endpoints
        └── validate.ts       # runtime validation before registration
```

## Development commands

| Command | Purpose |
|:---:|:---:|
| `pnpm run build` | Build artifacts into `dist/`: bundle `plugin.js`, generate and self-validate `meta.json` from `package.json`, write the `MUST_PLUSH_WITH_PACKAGE` marker |
| `pnpm run type` | Run `tsc --noEmit` for type checking |
| `pnpm run test` | Run the zero-dependency `node:test` suite, which loads the TypeScript sources under `src` directly |
| `pnpm run validate:specs` | Validate the spec-area schemas, positive and negative samples, and this repository's meta data |

Tests and validation are zero-dependency and run offline, with no network access and no dependency installation; running the tests needs Node 22.18 or newer (built-in type stripping).

## Build artifacts and optional author signing

`pnpm run build` clears `dist/` and writes `plugin.js`, `meta.json` and `MUST_PLUSH_WITH_PACKAGE`. Author signing is off by default and produces no signature files; while disabled, the artifacts are byte-for-byte identical to a plain build. To sign, set the following environment variables for the build process:

| Environment variable | Value | Notes |
|:---:|:---:|:---:|
| `AUTHOR_SIGN_ENABLE` | `true` | Only `true` enables signing (case-insensitive, surrounding whitespace ignored); any other value means off |
| `AUTHOR_SIGN_PRIVATE_KEY` | Ed25519 PKCS#8 PEM | The private key contents (line breaks may be written as literal `\n`) or a private key file path relative to the repository root |

Signing needs OpenSSL 3.0 or newer; set `OPENSSL_BIN` to point at the executable. After `plugin.js` is written, the build uses OpenSSL to make a naked-public-key detached signature over its raw bytes, writes `dist/plugin.js.author.sig` (64 binary bytes) and the public key `dist/author_pub.pem` derived from the private key, then verifies the signature with that public key. A missing, unreadable, non-PKCS#8 or non-Ed25519 private key, or any signing or self-check failure, fails the build instead of being skipped silently. Only `plugin.js` is signed, and no `meta.json.author.sig` is produced.

When releasing with signing enabled, ship `dist/plugin.js.author.sig` and `dist/author_pub.pem` with the package, and hand `author_pub.pem` to the plugin collection for `plugins/<author>/author_pub.pem`. The variables are read from the process environment only; the repository `.env` is not loaded.
