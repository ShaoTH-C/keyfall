import { AudioSampleSink, BlobSource, Input, MATROSKA, MP4, MPEG_TS, QTFF, VideoSampleSink, WEBM } from 'mediabunny';
import type { AudioSample, InputVideoTrack, VideoSinkDecoderOptions } from 'mediabunny';
import type { FrameSource, TimedFrame, Yuv } from '../worker/frames.ts';
import type { AudioLike, AudioSource } from '../worker/loudness.ts';

const VIDEO_FORMATS = [MP4, QTFF, MATROSKA, WEBM, MPEG_TS];

export interface OpenOptions {
  hardwareAcceleration?: 'no-preference' | 'prefer-hardware' | 'prefer-software';
}

// Bilibili's PC client puts nine ASCII zeros in front of its cached .m4s files
export async function stripCachePrefix(file: Blob): Promise<Blob> {
  if (file.size < 9) return file;
  const head = new Uint8Array(await file.slice(0, 9).arrayBuffer());
  return head.every((b) => b === 0x30) ? file.slice(9) : file;
}

function yuvOfTrack(cs: VideoColorSpaceInit): Yuv {
  const m = cs.matrix;
  const matrix = m === 'bt709' ? 'bt709' : 'bt601';
  return { matrix, fullRange: cs.fullRange ?? false };
}

async function decoderOptions(track: InputVideoTrack, choice: OpenOptions['hardwareAcceleration']): Promise<VideoSinkDecoderOptions> {
  if (choice) return { hardwareAcceleration: choice };
  const config = await track.getDecoderConfig();
  if (config && typeof VideoDecoder !== 'undefined') {
    const support = await VideoDecoder.isConfigSupported({ ...config, hardwareAcceleration: 'prefer-software' });
    if (support.supported) return { hardwareAcceleration: 'prefer-software' };
  }
  return { hardwareAcceleration: 'no-preference' };
}

export async function openVideoFile(file: Blob, opts: OpenOptions = {}): Promise<FrameSource> {
  const input = new Input({ source: new BlobSource(await stripCachePrefix(file)), formats: VIDEO_FORMATS });
  try {
    if (!(await input.canRead())) throw new Error('unsupported container (MP4, MOV, MKV, WebM and MPEG-TS work; remux FLV to MP4)');
    const found = await input.getPrimaryVideoTrack();
    if (!found) throw new Error('the file has no video track');
    const track = found;
    const codec = await track.getCodec();
    if (!(await track.canDecode())) throw new Error(`this browser cannot decode ${codec ?? (await track.getCodecParameterString()) ?? 'this'} video`);
    const start = await track.getFirstTimestamp();
    const duration = (await track.getDurationFromMetadata()) ?? (await track.computeDuration());
    const decoder = await decoderOptions(track, opts.hardwareAcceleration);
    const info = {
      duration: Number.isFinite(duration) && duration > 0 ? duration : null,
      start,
      width: await track.getDisplayWidth(),
      height: await track.getDisplayHeight(),
      codec,
      rotation: await track.getRotation(),
      yuv: yuvOfTrack(await track.getColorSpace()),
      decoder: decoder.hardwareAcceleration ?? 'no-preference',
    };

    async function* frames({ end, signal }: { end?: number; signal?: AbortSignal }): AsyncGenerator<TimedFrame> {
      const sink = new VideoSampleSink(track, decoder);
      for await (const sample of sink.samples(undefined, end)) {
        if (signal?.aborted) {
          sample.close();
          return;
        }
        const t = sample.timestamp;
        if (t + sample.duration <= 0) {
          sample.close();
          continue;
        }
        let frame: VideoFrame;
        try {
          frame = sample.toVideoFrame();
        } finally {
          sample.close();
        }
        yield { frame, t };
      }
    }

    return { info, frames, close: () => input.dispose() };
  } catch (e) {
    input.dispose();
    throw e;
  }
}

function audioLikeOf(sample: AudioSample): AudioLike {
  return {
    numberOfFrames: sample.numberOfFrames,
    numberOfChannels: sample.numberOfChannels,
    sampleRate: sample.sampleRate,
    format: sample.format,
    timestamp: sample.microsecondTimestamp,
    copyTo: (destination, options) => sample.copyTo(destination, options),
    close: () => sample.close(),
  };
}

export async function openAudioFile(file: Blob): Promise<AudioSource | null> {
  const input = new Input({ source: new BlobSource(await stripCachePrefix(file)), formats: VIDEO_FORMATS });
  try {
    const found = (await input.canRead()) ? await input.getPrimaryAudioTrack() : null;
    if (!found) {
      input.dispose();
      return null;
    }
    const track = found;
    const codec = await track.getCodec();
    if (!(await track.canDecode())) throw new Error(`this browser cannot decode ${codec ?? (await track.getCodecParameterString()) ?? 'this'} audio`);
    const duration = (await track.getDurationFromMetadata()) ?? (await track.computeDuration());
    const info = {
      codec,
      sampleRate: await track.getSampleRate(),
      channels: await track.getNumberOfChannels(),
      start: await track.getFirstTimestamp(),
      duration: Number.isFinite(duration) && duration > 0 ? duration : null,
    };

    async function* chunks({ end, signal }: { end?: number; signal?: AbortSignal }): AsyncGenerator<AudioLike> {
      const sink = new AudioSampleSink(track);
      for await (const sample of sink.samples(undefined, end)) {
        if (signal?.aborted) {
          sample.close();
          return;
        }
        yield audioLikeOf(sample);
      }
    }

    return { info, chunks, close: () => input.dispose() };
  } catch (e) {
    input.dispose();
    throw e;
  }
}
