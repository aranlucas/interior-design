import { aiConnection } from "./ai-provider.server";
import { ENV } from "varlock/env";
import { defaultImageModel } from "./image-settings";
import { user, devBypass } from "./auth.server";
import { roomById, roomSummaries } from "./storage.server";

export async function readStudio(request: Request) {
  const identity = await user(request);
  return {
    session: {
      user: identity,
      local: devBypass(),
      authConfigured: !!ENV.AUTH_CLIENT_ID,
      generationConfigured: !!aiConnection().apiKey,
      ...(aiConnection().routed ? { viaZeroRouter: true } : {}),
      imageModel: defaultImageModel,
    },
    rooms: identity ? roomSummaries(identity.sub) : [],
  };
}

export async function readStudioRooms(request: Request) {
  const identity = await user(request);
  return identity ? roomSummaries(identity.sub) : [];
}

export async function readStudioRoom(request: Request, id: string) {
  const identity = await user(request);
  const room = identity && roomById(identity.sub, id);
  if (!room) throw new Response("Room not found", { status: 404 });
  return room;
}
