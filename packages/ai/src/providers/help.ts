// Field help content (refinement NF-06). Data only: the connection form renders what this module returns and holds no provider
// knowledge. Pure (no network, no Node APIs), re-exported by ./registry so the renderer reads it through `@nocturne/ai/providers`.
//
// Every link below was fetched on 2026-11-24 and answered with the documentation page named in its label; see docs/TECH_DECISIONS.md
// ("Field help (NF-06)"). Pages that need a sign-in (for example the OpenAI dashboard) cannot be verified and are therefore NOT linked;
// the text says where to look instead. Help text never contains a user value, an example key, or a placeholder in angle brackets.
import type { AdapterType } from '@nocturne/domain';

export interface ProviderHelpLink { label: string; url: string }

export const HELP_FIELDS = ['endpoint', 'apiKey', 'chatModel', 'embeddingModel'] as const;
export type HelpField = (typeof HELP_FIELDS)[number];
/** The visible name of each field, used for the accessible name of its help button ("Help: Endpoint"). */
export const HELP_FIELD_LABELS: Record<HelpField, string> = {
  endpoint: 'Endpoint',
  apiKey: 'API key',
  chatModel: 'Chat model ID',
  embeddingModel: 'Embedding model'
};

export interface FieldHelpContent {
  /** One or two plain sentences: what the field is and where its value comes from. */
  summary: string;
  /** Short steps or notes, shown as a list. May be empty. */
  steps: readonly string[];
  /** Official documentation for this field only. May be empty. */
  links: readonly ProviderHelpLink[];
}
export type FieldHelpSet = Record<HelpField, FieldHelpContent>;

const link = (label: string, url: string): ProviderHelpLink => ({ label, url });

export const LINKS = {
  lmServer: link('LM Studio: running the local server', 'https://lmstudio.ai/docs/developer/core/server'),
  lmOpenAi: link('LM Studio: OpenAI compatibility endpoints', 'https://lmstudio.ai/docs/developer/openai-compat'),
  lmModels: link('LM Studio: List Models endpoint', 'https://lmstudio.ai/docs/developer/openai-compat/models'),
  lmAuth: link('LM Studio: API tokens (authentication)', 'https://lmstudio.ai/docs/developer/core/authentication'),
  lmLs: link('LM Studio: lms ls (list downloaded models)', 'https://lmstudio.ai/docs/cli/local-models/ls'),
  lmEmbeddings: link('LM Studio: Embeddings endpoint', 'https://lmstudio.ai/docs/developer/openai-compat/embeddings'),
  ollamaIntro: link('Ollama API: introduction and base URLs', 'https://docs.ollama.com/api/introduction'),
  ollamaAuth: link('Ollama API: authentication', 'https://docs.ollama.com/api/authentication'),
  ollamaQuickstart: link('Ollama: quickstart (run a model locally)', 'https://docs.ollama.com/quickstart'),
  ollamaTags: link('Ollama API: list models', 'https://docs.ollama.com/api/tags'),
  ollamaEmbeddings: link('Ollama: embeddings', 'https://docs.ollama.com/capabilities/embeddings'),
  openAiAuth: link('OpenAI API reference: authentication', 'https://developers.openai.com/api/reference/overview#authentication'),
  openAiModels: link('OpenAI API: models', 'https://developers.openai.com/api/docs/models'),
  openAiModelList: link('OpenAI API reference: list models', 'https://developers.openai.com/api/reference/resources/models/methods/list'),
  openAiEmbeddings: link('OpenAI API: vector embeddings', 'https://developers.openai.com/api/docs/guides/embeddings')
} as const;

const NEVER_STARTS = 'Nocturne never starts a server or loads a model for you.';

export const LM_STUDIO_HELP: FieldHelpSet = {
  endpoint: {
    summary: 'The address of the LM Studio server on this computer. The LM Studio preset uses http://127.0.0.1:1234/v1. Use a different port only if you changed it in LM Studio.',
    steps: [
      'Open LM Studio and go to the Developer tab. Turn on the Start server switch.',
      'Or start it from a terminal with: lms server start',
      NEVER_STARTS + ' If Test connection says the server is not reachable, the server is not running yet.'
    ],
    links: [LINKS.lmServer, LINKS.lmOpenAi]
  },
  apiKey: {
    summary: 'LM Studio needs no API key unless you turned on token authentication. Leave this empty otherwise.',
    steps: [
      'If you require authentication: in LM Studio open the Developer tab, then Server Settings, then Manage Tokens, and create a token.',
      'Copy the token when LM Studio shows it. LM Studio does not show it again. Paste it here.',
      'Nocturne stores the key with the operating system and never shows it again.'
    ],
    links: [LINKS.lmAuth]
  },
  chatModel: {
    summary: 'The identifier of a chat model that LM Studio has downloaded, written exactly as LM Studio names it.',
    steps: [
      'Press Test connection to see the names the server reports, then pick one. Or run lms ls in a terminal to list downloaded models.',
      'Load the model in LM Studio yourself if it is not loaded. ' + NEVER_STARTS,
      'No model is chosen for you.'
    ],
    links: [LINKS.lmModels, LINKS.lmLs]
  },
  embeddingModel: {
    summary: 'A separate embedding model that LM Studio has downloaded. It turns text into numbers for searching approved sources. Chat models usually cannot do this.',
    steps: [
      'Run lms ls --embedding in a terminal to list downloaded embedding models, or look in LM Studio.',
      'A name in the server list is not proof that it can embed. Use Test embedding to check it.',
      'Use the same embedding model for indexing and searching. ' + NEVER_STARTS
    ],
    links: [LINKS.lmEmbeddings, LINKS.lmLs]
  }
};

export const OLLAMA_HELP: FieldHelpSet = {
  endpoint: {
    summary: 'The address of the Ollama server on this computer, without /api. The Ollama preset uses http://127.0.0.1:11434.',
    steps: [
      'Install Ollama and open it. The local server then listens on port 11434.',
      'On Linux, or if the server is not running, start it from a terminal with: ollama serve',
      NEVER_STARTS
    ],
    links: [LINKS.ollamaIntro, LINKS.ollamaQuickstart]
  },
  apiKey: {
    summary: 'The local Ollama server needs no API key. Leave this empty.',
    steps: [
      'Only Ollama\'s hosted cloud service (a different address) uses API keys. Nocturne\'s Ollama preset points at the local server.',
      'If you use a key, Nocturne stores it with the operating system and never shows it again.'
    ],
    links: [LINKS.ollamaAuth]
  },
  chatModel: {
    summary: 'The name of a model you already pulled with Ollama, written exactly as Ollama names it.',
    steps: [
      'Press Test connection to see the names the server reports, then pick one.',
      'Pull models with Ollama yourself. ' + NEVER_STARTS,
      'No model is chosen for you.'
    ],
    links: [LINKS.ollamaTags, LINKS.ollamaQuickstart]
  },
  embeddingModel: {
    summary: 'The name of an Ollama embedding model you already pulled. It turns text into numbers for searching approved sources.',
    steps: [
      'A name in the server list is not proof that it can embed. Use Test embedding to check it.',
      'Use the same embedding model for indexing and searching. ' + NEVER_STARTS
    ],
    links: [LINKS.ollamaEmbeddings]
  }
};

export const OPENAI_HELP: FieldHelpSet = {
  endpoint: {
    summary: 'OpenAI\'s hosted API lives at https://api.openai.com/v1. The OpenAI preset fills this in.',
    steps: [
      'This is an online service. Requests leave this computer and may be billed to your OpenAI account.',
      'Nothing from your library is sent unless you approve sources for an assistant that uses this connection.'
    ],
    links: [LINKS.openAiAuth]
  },
  apiKey: {
    summary: 'OpenAI requires a secret API key. You create it in your own OpenAI account.',
    steps: [
      'Sign in to the OpenAI platform in your browser, open the API keys page in your organization settings, and create a key. That page needs a sign-in, so Nocturne does not link to it.',
      'Treat the key as a password. Do not share it. Nocturne stores it with the operating system and never shows it again.'
    ],
    links: [LINKS.openAiAuth]
  },
  chatModel: {
    summary: 'The ID of an OpenAI model your account can use, written exactly as OpenAI names it.',
    steps: [
      'Press Test connection to see the model IDs OpenAI reports for your key, then pick one.',
      'No model is chosen for you. Different models have different prices.'
    ],
    links: [LINKS.openAiModels, LINKS.openAiModelList]
  },
  embeddingModel: {
    summary: 'The ID of an OpenAI embedding model. It turns text into numbers for searching approved sources.',
    steps: [
      'A name in the model list is not proof that it can embed. Use Test embedding to check it.',
      'Embedding sends source text to OpenAI, but only for sources you approved and a destination you confirmed.',
      'Use the same embedding model for indexing and searching.'
    ],
    links: [LINKS.openAiEmbeddings]
  }
};

/**
 * Help for a server of unknown make: used when no preset is chosen, when Custom is chosen, or when the server type was changed away
 * from the preset's type. It never names a provider and never guesses one from the address.
 */
export const GENERIC_HELP: Record<AdapterType, FieldHelpSet> = {
  'openai-compatible': {
    endpoint: {
      summary: 'The base address of a server that speaks the OpenAI-style API, usually ending in /v1.',
      steps: [
        'Ask the person or service that runs the server, or read its documentation.',
        'The server must already be running. ' + NEVER_STARTS,
        'Addresses beyond this computer are shown with a warning because requests would leave it.'
      ],
      links: []
    },
    apiKey: {
      summary: 'Only needed if the server requires one. Create it in that service\'s own account or settings.',
      steps: [
        'Leave this empty for a server that needs no key.',
        'Nocturne stores the key with the operating system, never shows it again, and refuses to send it over plain http beyond this computer.'
      ],
      links: []
    },
    chatModel: {
      summary: 'The model ID exactly as the server names it.',
      steps: [
        'Press Test connection to see the names the server reports, then pick one. If it cannot list models, use the name from its documentation.',
        'No model is chosen for you.'
      ],
      links: []
    },
    embeddingModel: {
      summary: 'The ID of a separate embedding model on this server. It turns text into numbers for searching approved sources.',
      steps: [
        'Not every server offers embeddings. Use Test embedding to check.',
        'Use the same embedding model for indexing and searching.'
      ],
      links: []
    }
  },
  ollama: {
    endpoint: {
      summary: 'The address of an Ollama server, without /api, for example http://127.0.0.1:11434 for one on this computer.',
      steps: ['The server must already be running. ' + NEVER_STARTS],
      links: []
    },
    apiKey: {
      summary: 'Usually empty. A local Ollama server needs no key. Enter one only if your server is set up to require it.',
      steps: ['Nocturne stores the key with the operating system, never shows it again, and refuses to send it over plain http beyond this computer.'],
      links: []
    },
    chatModel: {
      summary: 'The name of a model already available on that Ollama server, exactly as the server names it.',
      steps: ['Press Test connection to see the names the server reports, then pick one.', 'No model is chosen for you.'],
      links: []
    },
    embeddingModel: {
      summary: 'The name of a separate embedding model available on that Ollama server.',
      steps: ['A name in the server list is not proof that it can embed. Use Test embedding to check it.', 'Use the same embedding model for indexing and searching.'],
      links: []
    }
  }
};

// ---------------------------------------------------------------------------------------------------------------------
// Links open only through the main process, and only when they are one of the documentation pages listed above.

/** Hosts that official help links may point to. */
export const HELP_LINK_HOSTS: readonly string[] = ['lmstudio.ai', 'docs.ollama.com', 'developers.openai.com'];

/** Every help URL in this module, deduplicated. */
export function allHelpLinks(): ProviderHelpLink[] {
  const seen = new Map<string, ProviderHelpLink>();
  const add = (links: readonly ProviderHelpLink[]) => { for (const l of links) if (!seen.has(l.url)) seen.set(l.url, l); };
  for (const set of [LM_STUDIO_HELP, OLLAMA_HELP, OPENAI_HELP, ...Object.values(GENERIC_HELP)]) for (const f of HELP_FIELDS) add(set[f].links);
  return [...seen.values()];
}

const keyOf = (u: URL): string => u.origin + u.pathname;

/**
 * If `url` is one of the registered documentation pages, returns that page's registered URL. Otherwise null. The match ignores the
 * fragment and rejects anything with a query string, credentials, a port, or a scheme other than https, so a renderer cannot use the
 * help path to open an arbitrary address or to carry data out in a URL.
 */
export function matchHelpUrl(url: unknown, links: readonly ProviderHelpLink[] = allHelpLinks()): string | null {
  if (typeof url !== 'string' || url.length > 300) return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.port !== '' || u.search !== '') return null;
  if (!HELP_LINK_HOSTS.includes(u.hostname)) return null;
  const hit = links.find((l) => keyOf(new URL(l.url)) === keyOf(u));
  return hit ? hit.url : null;
}
