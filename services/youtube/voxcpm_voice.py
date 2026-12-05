"""Café com IA approved synthetic narrator; reference is the actual approved WAV."""
import hashlib, json, pathlib, time, subprocess
OPENING = "Bom dia.\nSeja bem vindo ao café com IA.\nPreparado para receber sua Dose Diária?\nNão esqueça de deixar o seu like e se inscrever no canal."
CLOSING = "E por hoje é só!\nUm excelente dia para você!\nNos encontramos amanhã no mesmo horário."
REFERENCE = pathlib.Path(__file__).parent / "voice" / "cafe-approved.wav"
REFERENCE_SHA256 = "c4e6a291bd342ab84ace7a5930a2b52174894155bdd71a2effe8cdfa436a6302"
REFERENCE_TRANSCRIPT = REFERENCE.with_suffix(".json")
def blocks(articles):
    if not articles or any(not isinstance(t,str) or not t.strip() for t in articles):
        raise ValueError("Narration requires nonempty article texts")
    return [OPENING,*[t.strip() for t in articles],CLOSING]
def continuous_groups(parts,limit=1100):
    """Prefer one continuous take; group whole articles for longer daily editions."""
    groups=[]
    current=""
    for part in parts:
        if current and len(current)+2+len(part)>limit:
            groups.append(current)
            current=part
        else:
            current=(current+"\n\n"+part).strip()
    if current:groups.append(current)
    return groups
def narrate(articles,out):
    import numpy as np
    import soundfile as sf
    from voxcpm import VoxCPM
    out=pathlib.Path(out)
    out.mkdir(parents=True,exist_ok=True)
    if hashlib.sha256(REFERENCE.read_bytes()).hexdigest()!=REFERENCE_SHA256:
        raise ValueError("Approved voice reference changed")
    parts=blocks(articles)
    (out/"script.txt").write_text("\n\n".join(parts),encoding="utf-8")
    started=time.monotonic()
    model=VoxCPM.from_pretrained("openbmb/VoxCPM2",load_denoiser=False,optimize=False,device="cpu")
    sr=model.tts_model.sample_rate
    if sr!=48000:raise ValueError("Unexpected model sample rate")
    pause=np.zeros(round(sr*0.42),dtype=np.float32)
    segments=[]
    metrics=[]
    # Use the approved clip and its exact transcript as continuation context.
    reference_metadata=json.loads(REFERENCE_TRANSCRIPT.read_text(encoding="utf-8"))
    if reference_metadata["sha256"] != REFERENCE_SHA256 or not reference_metadata.get("text","").strip():
        raise ValueError("Missing exact approved reference transcript")
    prompt_text=reference_metadata["text"]
    # Keep the opening and closing separate and limit each take to a coherent block.
    groups=parts
    for idx,part in enumerate(groups):
        t=time.monotonic()
        wav=np.asarray(model.generate(text=part,reference_wav_path=str(REFERENCE),prompt_wav_path=str(REFERENCE),prompt_text=prompt_text,cfg_value=2.0,inference_timesteps=32,seed=42),dtype=np.float32).reshape(-1)
        if not wav.size or not np.isfinite(wav).all() or np.max(np.abs(wav))<1e-5:
            raise ValueError(f"Invalid audio segment {idx}")
        segments.append(wav)
        if idx<len(groups)-1:segments.append(pause)
        words=len(part.split())
        wpm=words*60/(wav.size/sr)
        if not 85 <= wpm <= 230:
            raise ValueError(f"Unexpected narration pace in segment {idx}: {wpm:.0f} wpm; check for truncation or repetition")
        metrics.append({"segment":idx,"seconds":wav.size/sr,"words":words,"words_per_minute":round(wpm,1),"generation_seconds":time.monotonic()-t})
        print("Audio segment",idx,"completed",round(wav.size/sr,2),"s",flush=True)
    waveform=np.concatenate(segments)
    sf.write(out/"audio-raw.wav",waveform,sr,subtype="PCM_24")
    subprocess.run(["ffmpeg","-y","-loglevel","error","-i",str(out/"audio-raw.wav"),"-af","loudnorm=I=-16:TP=-1.5:LRA=7","-ar","48000","-c:a","pcm_s24le",str(out/"audio.wav")],check=True)
    subprocess.run(["ffmpeg","-y","-loglevel","error","-i",str(out/"audio.wav"),"-codec:a","libmp3lame","-b:a","320k",str(out/"audio.mp3")],check=True)
    (out/"voice-metadata.json").write_text(json.dumps({"model":"openbmb/VoxCPM2","reference_sha256":REFERENCE_SHA256,"sample_rate":sr,"duration_seconds":waveform.size/sr,"total_seconds":time.monotonic()-started,"inference_timesteps":32,"cloning_mode":"reference_and_continuation","continuous_takes":len(groups),"segments":metrics},indent=2))
