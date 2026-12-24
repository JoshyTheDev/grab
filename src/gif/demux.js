// X serves MP4 only; naming the format keeps the other demuxers out of the bundle.
export { BlobSource, Input, EncodedPacketSink } from 'mediabunny';
import { MP4, QTFF } from 'mediabunny';
export const FORMATS = [MP4, QTFF];
