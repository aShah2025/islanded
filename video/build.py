"""Cut the captured frames and the music bed into the final video.

    python3 video/build.py <framesDir> <music.wav> <out.mp4>
"""
import subprocess
import sys
from pathlib import Path

FPS = 30
frames, music, out = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
# (scene, crossfade into the next scene in seconds; 0 = straight cut)
ORDER = [("open", 0.5), ("question", 0.5), ("chart", 0.5), ("anomaly", 0.5), ("title", 0.6), ("live", 0), ("statewide", 0.5), ("tour", 0.5), ("tiers", 0.5),
         ("tide", 0), ("winter", 0), ("fix", 0), ("address", 0.5), ("replay", 0.7), ("end", 0)]

args, graph, total = ["ffmpeg", "-y", "-loglevel", "error"], [], 0.0
cur = None
for i, (name, _) in enumerate(ORDER):
    n = len(list((frames / name).glob("*.jpg")))
    if not n:
        sys.exit(f"no frames for {name}")
    args += ["-framerate", str(FPS), "-i", str(frames / name / "%05d.jpg")]
    graph.append(f"[{i}:v]scale=1920:1080:flags=lanczos,setsar=1,format=yuv420p,settb=1/{FPS}[s{i}]")
    length = n / FPS
    if cur is None:
        cur, total = f"s{i}", length
        continue
    d = ORDER[i - 1][1]
    nxt = f"m{i}"
    if d > 0:
        graph.append(f"[{cur}][s{i}]xfade=transition=fade:duration={d}:offset={total - d:.3f}[{nxt}]")
        total += length - d
    else:
        graph.append(f"[{cur}][s{i}]concat=n=2:v=1:a=0,settb=1/{FPS},fps={FPS}[{nxt}]")
        total += length
    cur = nxt
mi = len(ORDER)
args += ["-i", music]
graph.append(f"[{mi}:a]atrim=0:{total:.3f},afade=t=out:st={total - 3.5:.3f}:d=3.5[a]")
args += ["-filter_complex", ";".join(graph), "-map", f"[{cur}]", "-map", "[a]",
         "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", "-r", str(FPS),
         "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", out]
print(f"total {total:.1f} s")
subprocess.run(args, check=True)
print("wrote", out)
