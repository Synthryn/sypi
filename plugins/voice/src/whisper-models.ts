/**
 * The speech models the panel can fetch, each pinned to one commit of the ggerganov/whisper.cpp
 * repository on Hugging Face and to the SHA-256 and size that repository lists for the file
 * (its file-metadata API, `lfs.oid` and `size`). Nothing else is ever fetched.
 */
export interface PinnedModel {
  readonly id: string;
  /** The file name inside the model folder. */
  readonly file: string;
  readonly url: string;
  readonly sha256: string;
  readonly bytes: number;
}

const COMMIT = "5359861c739e955e79d9a303bcbc70fb988958b1";
const model = (id: string, sha256: string, bytes: number): PinnedModel => ({
  id,
  file: `ggml-${id}.bin`,
  url: `https://huggingface.co/ggerganov/whisper.cpp/resolve/${COMMIT}/ggml-${id}.bin`,
  sha256,
  bytes,
});

export const WHISPER_MODELS: readonly PinnedModel[] = [
  model("tiny.en", "921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f", 77704715),
  model("tiny", "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21", 77691713),
  model("base.en", "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002", 147964211),
  model("base", "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe", 147951465),
  model("small.en", "c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d", 487614201),
  model("small", "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b", 487601967),
];

export const WHISPER_IDS = WHISPER_MODELS.map(({ id }) => id);
