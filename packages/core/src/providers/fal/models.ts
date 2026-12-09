/** Text-prompt endpoints supported by the Desktop Studio and their published input schemas.
 * https://fal.ai/models/fal-ai/kling-video/v2.6/pro/text-to-video/api
 * https://fal.ai/models/tripo3d/h3.1/text-to-3d/api
 */
export const FAL_STUDIO_MODELS = [
  { kind: "video", name: "Kling 2.6 Pro", id: "fal-ai/kling-video/v2.6/pro/text-to-video" },
  { kind: "3d", name: "Tripo H3.1", id: "tripo3d/h3.1/text-to-3d" },
] as const;
