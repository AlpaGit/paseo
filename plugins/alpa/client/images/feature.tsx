import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { IMAGES_ROW, imagesRowSchema } from "../../shared/images/contracts.js";
import { messages } from "./messages.js";
import { ImagesRowView } from "./row.js";
import { ImagesSettings } from "./settings.js";

export function contributeImages(client: PluginClientContext): PluginCleanup {
  const removers = [
    client.addTimelineRenderer({
      ...IMAGES_ROW,
      schema: imagesRowSchema,
      Component: ImagesRowView,
    }),
    client.addSettingsScreen({
      id: "images",
      title: messages.message("title"),
      icon: "Image",
      Component: ImagesSettings,
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
