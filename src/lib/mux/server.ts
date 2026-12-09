import Mux from "@mux/ts";

function getMuxClient() {
  const tokenId = process.env.MUX_TOKEN_ID;
  const tokenSecret = process.env.MUX_TOKEN_SECRET;

  if (!tokenId || !tokenSecret) {
    throw new Error("Mux credentials are not configured.");
  }

  return new Mux({ tokenId, tokenSecret });
}

export async function createMuxDirectUpload(corsOrigin: string) {
  return getMuxClient().video.uploads.create({
    cors_origin: corsOrigin,
    new_asset_settings: {
      playback_policies: ["signed"],
    },
  });
}

export async function cancelMuxDirectUpload(uploadId: string) {
  return getMuxClient().video.uploads.cancel(uploadId);
}

export async function createMuxPlaybackToken(playbackId: string) {
  const keyId = process.env.MUX_SIGNING_KEY_ID;
  const keySecret = process.env.MUX_PRIVATE_KEY;

  if (!keyId || !keySecret) {
    throw new Error("Mux playback signing keys are not configured.");
  }

  const mux = new Mux();
  return mux.jwt.signPlaybackId(playbackId, {
    type: "video",
    expiration: "15m",
    keyId,
    keySecret,
  });
}
