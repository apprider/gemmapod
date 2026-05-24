import { text, select, spinner, isCancel, cancel } from "@clack/prompts";
import { detectOllama, type OllamaInfo } from "../wizard/ollamaDetect.js";

export interface ProviderChoice {
  provider: "ollama" | "custom";
  providerUrl: string;
  model: string;
  apiKey?: string;
}

const OLLAMA_DEFAULT_URL = "http://localhost:11434";

/**
 * Interactive provider-first model selection.
 *
 * Flow:
 *  1. Offer provider choice: Ollama (local) or Custom (OpenAI-compatible)
 *  2. Ollama: detect, list models, pick one
 *  3. Custom: prompt for URL, model name, optional API key
 */
export async function selectProvider(opts: {
  defaultModel?: string;
  defaultProvider?: string;
  providerUrl?: string;
  apiKey?: string;
}): Promise<ProviderChoice> {
  // 1. Provider choice
  const providerChoice = await select({
    message: "🎯 Choose AI provider",
    options: [
      { value: "ollama", label: "Ollama (local)", hint: "gemma4, llama3, mistral — runs on your machine" },
      { value: "custom", label: "Custom (OpenAI-compatible)", hint: "OpenAI, Anthropic, Groq, or any /v1 endpoint" },
    ],
    initialValue: opts.defaultProvider === "custom" ? "custom" : "ollama",
  });

  if (isCancel(providerChoice)) { cancel("Cancelled."); process.exit(0); }

  if (providerChoice === "ollama") {
    return selectOllamaModel(opts);
  }

  return selectCustomProvider(opts);
}

async function selectOllamaModel(opts: {
  defaultModel?: string;
}): Promise<ProviderChoice> {
  const s = spinner();
  s.start("Detecting Ollama...");
  const ollama = await detectOllama();

  if (!ollama || ollama.models.length === 0) {
    s.stop("Ollama not found or no models available");
    const model = opts.defaultModel ?? "gemma4:e4b";
    return {
      provider: "ollama",
      providerUrl: OLLAMA_DEFAULT_URL,
      model,
    };
  }

  s.stop(`Ollama found at ${ollama.url} (${ollama.models.length} models)`);

  const preselect = ollama.models.includes(opts.defaultModel ?? "")
    ? opts.defaultModel
    : ollama.models[0];

  const modelChoice = await select({
    message: "Choose Ollama model",
    options: ollama.models.map((m) => ({
      value: m,
      label: m,
      hint: m.startsWith("gemma4") ? "recommended" : undefined,
    })),
    initialValue: preselect,
  });

  if (isCancel(modelChoice)) { cancel("Cancelled."); process.exit(0); }

  return {
    provider: "ollama",
    providerUrl: ollama.url,
    model: modelChoice as string,
  };
}

async function selectCustomProvider(opts: {
  defaultModel?: string;
  providerUrl?: string;
  apiKey?: string;
}): Promise<ProviderChoice> {
  const apiKeyFromEnv = opts.apiKey ?? process.env.GEMMAPOD_API_KEY;

  // Base URL
  const urlRaw = await text({
    message: "Provider URL (OpenAI-compatible /v1 endpoint)",
    placeholder: "https://api.openai.com/v1",
    initialValue: opts.providerUrl ?? process.env.GEMMAPOD_PROVIDER_URL ?? "https://api.openai.com/v1",
    validate: (v) => (v.trim() ? undefined : "URL is required"),
  });
  if (isCancel(urlRaw)) { cancel("Cancelled."); process.exit(0); }

  // API key (only prompt if not in env)
  let apiKey = apiKeyFromEnv;
  if (!apiKey) {
    const keyRaw = await text({
      message: "API key (leave blank if not needed)",
      placeholder: "sk-...",
    });
    if (isCancel(keyRaw)) { cancel("Cancelled."); process.exit(0); }
    apiKey = ((keyRaw as string).trim()) || undefined;
  }

  // Model
  const modelRaw = await text({
    message: "Model name",
    placeholder: "gpt-4o",
    initialValue: opts.defaultModel ?? "gpt-4o",
    validate: (v) => (v.trim() ? undefined : "Model is required"),
  });
  if (isCancel(modelRaw)) { cancel("Cancelled."); process.exit(0); }

  return {
    provider: "custom",
    providerUrl: (urlRaw as string).trim(),
    model: (modelRaw as string).trim(),
    apiKey,
  };
}

/**
 * Non-interactive provider resolution: returns sensible defaults
 * without prompting (for CI / non-TTY use).
 */
export function resolveProviderNonInteractive(opts: {
  podModel?: string;
  providerUrl?: string;
  apiKey?: string;
}): ProviderChoice {
  // OpenAPI-compatible if URL explicitly set and not the default Ollama host
  const isCustom = !!opts.providerUrl &&
    !/^https?:\/\/(localhost|127\.0\.0\.1):11434\/?$/.test(opts.providerUrl);
  return {
    provider: isCustom ? "custom" : "ollama",
    providerUrl: opts.providerUrl ?? OLLAMA_DEFAULT_URL,
    model: opts.podModel ?? "gemma4:e4b",
    apiKey: opts.apiKey ?? process.env.GEMMAPOD_API_KEY,
  };
}
