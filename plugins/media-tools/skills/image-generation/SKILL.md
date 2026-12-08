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

1. Use the source image's known file path. For uploads, check the current
   turn's `ImageMediaPaths` or the available entries under Earlier Attachments.
   Ask for the image again if its file is unavailable.
2. With `hybridai__image_generate`, check that the tool advertises
   `image_base64`. Set it to `<file-base64:/path/to/source.png>` using the
   actual source path, and use `prompt` for the requested changes. The
   runtime sends the original file bytes.
3. With the local `image_generate` tool from `media-tools`, pass the source
   path in `image`, or use `images` for multiple reference paths. It accepts
   workspace paths, media cache paths, and safe current-turn Discord CDN URLs.
4. Always supply the source to the editing tool. For precise markups that
   must preserve the surrounding pixels, use an available local image editor
   to draw on a copy of the source and verify the result. If no available
   editing method accepts the source, report that limitation.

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
