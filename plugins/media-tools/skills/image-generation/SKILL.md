---
name: image-generation
description: Generate or edit raster images with a local or hosted image tool.
metadata:
  hybridclaw:
    category: media
    tags:
      - image
      - generation
      - media
      - raster
user-invocable: true
---

# Image Generation

Use an image tool when the user asks you to create, generate, render, edit,
restyle, or make a deliverable raster image. Use `vision_analyze` to inspect
or describe an existing image.

## Edits

Always supply the source image and describe the changes in `prompt`.

- For a previous `hybridai__image_generate` result, pass its exact URL in
  `image_url` when the tool offers that field. Skip the download.
- For uploads, find the file in `ImageMediaPaths` or Earlier Attachments.
  If the hosted tool offers `image_base64`, set it to
  `<file-base64:/path/to/source.png>` using the actual path. Supply only
  one source field.
- With local `image_generate`, pass the source in `image` or multiple
  references in `images`. It accepts workspace paths, media cache paths,
  and safe current-turn Discord CDN URLs.

For precise markups that must preserve surrounding pixels, use an available
local editor on a copy and verify the result. If the source is unavailable,
ask for the image again. If no available editor accepts it, say so.

## New images

Use `hybridai__image_generate` with `prompt` and optional `shape`, or use local
`image_generate` with `prompt` and optional `aspectRatio`, `size`, `quality`,
and `count`. Local `image_generate` supports `action: "list"` to check
provider readiness. If neither tool is available, the `media-tools` plugin
failed to load; tell the user to check `hybridclaw plugin list`.

Keep prompts concrete and visual. Include subject, composition, style, colors,
format, and any text that must appear in the image.

Return the image using the artifact or URL the tool returns. Mention provider
warnings that affect requested options.
