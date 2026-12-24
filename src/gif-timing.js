// Average frame rate of an MP4, read from its index without decoding anything.
export async function frameRate(blob) {
  const { FORMATS, BlobSource, Input } = await import('./gif/demux.js');
  const input = new Input({ source: new BlobSource(blob), formats: FORMATS });
  const track = await input.getPrimaryVideoTrack();
  return (await track.computePacketStats()).averagePacketRate;
}
