import { aiGatewayEndpoint } from "./ai-gateway.js";

export const nimResponseTokens = 8192;

export const workersAIModel = {
  id: "@cf/openai/gpt-oss-120b",
  name: "GPT-OSS 120B (Workers AI)",
  provider: "workers-ai",
  label: "Workers AI",
  contextTokens: 128_000,
  outputTokens: 4096,
  vision: false,
};

export const openAIProviders = [
  {
    provider: "nvidia-nim",
    label: "NVIDIA NIM",
    secretKey: "NVIDIA_API_KEY",
    gatewayPath: "custom-nvidia-nim/v1/chat/completions",
    directUrl: "https://integrate.api.nvidia.com/v1/chat/completions",
    models: [
      {
        id: "thinkingmachines/inkling-2-mini",
        name: "Inkling 2 Mini (NIM)",
        contextTokens: 1_048_576,
        outputTokens: nimResponseTokens,
        vision: false,
        completionOptions: { max_tokens: nimResponseTokens, reasoning_effort: "low" },
      },
      {
        id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
        name: "Nemotron 3.5 Super VL 120B (NIM)",
        contextTokens: 262_144,
        outputTokens: nimResponseTokens,
        vision: true,
        completionOptions: { max_tokens: nimResponseTokens, chat_template_kwargs: { enable_thinking: false } },
      },
    ],
  },
  {
    provider: "xkiro",
    label: "xKiro",
    secretKey: "XKIRO_API_KEY",
    gatewayPath: "custom-xkiro/v1/chat/completions",
    directUrl: "https://api.xkiro.com/v1/chat/completions",
    models: [
      { id: "cohere/command-a-plus", name: "Command A Plus (xKiro)", contextTokens: 436_000, outputTokens: 8192, vision: true },
      { id: "subquadratic/subq-savant-1.4:free", name: "SubQ Savant 1.4 Free (xKiro)", contextTokens: 4_194_304, outputTokens: 8192, vision: true },
      { id: "qwen/qwen3.8-max:free", name: "Qwen 3.8 Max Free (xKiro)", contextTokens: 1_000_000, outputTokens: 8192, vision: true },
    ],
  },
  {
    provider: "siliconflow",
    label: "SiliconFlow",
    secretKey: "SILICONFLOW_API_KEY",
    gatewayPath: "custom-siliconflow/v1/chat/completions",
    directUrl: "https://api.siliconflow.cn/v1/chat/completions",
    models: [
      { id: "Qwen/Qwen3-VL-8B-Thinking", name: "Qwen 3 VL 8B Thinking (SiliconFlow)", contextTokens: 262_144, outputTokens: 8192, vision: true },
      { id: "THUDM/GLM-4-9B-0414", name: "GLM-4 9B (SiliconFlow)", contextTokens: 32_768, outputTokens: 4096, vision: false },
    ],
  },
  {
    provider: "vaaya",
    label: "Vaaya",
    secretKey: "VAAYA_API_KEY",
    gatewayPath: "custom-vaaya/api/llm/v1/chat/completions",
    directUrl: "https://vaaya.ai/api/llm/v1/chat/completions",
    models: [
      { id: "vaaya/free", name: "Vaaya Free", contextTokens: 24_000, outputTokens: 4096, vision: false },
    ],
  },
];

export function configuredGatewayModels(env, { surface = "openai-v1" } = {}) {
  const models = [];
  for (const config of openAIProviders) {
    const apiKey = env?.[config.secretKey]?.trim();
    if (!apiKey) continue;
    const target = aiGatewayEndpoint(env, config.gatewayPath, config.directUrl, {
      metadata: { surface, provider: config.provider },
    });
    for (const model of config.models) {
      models.push({
        ...model,
        vision: !!model.vision,
        provider: config.provider,
        label: config.label,
        type: "openai",
        endpoint: target.url,
        apiKey,
        headers: target.headers,
        viaGateway: target.viaGateway,
      });
    }
  }
  if (env?.AI) {
    models.push({
      ...workersAIModel,
      type: "workers-ai",
    });
  }
  return models;
}
