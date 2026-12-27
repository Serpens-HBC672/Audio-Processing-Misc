"""Local-only Pop2Piano inference. Requires the original HF snapshot."""
import sys
import torch
import soundfile as sf
from transformers import Pop2PianoForConditionalGeneration
from transformers.models.pop2piano.feature_extraction_pop2piano import Pop2PianoFeatureExtractor
from transformers.models.pop2piano.tokenization_pop2piano import Pop2PianoTokenizer

root, audio, output, device = sys.argv[1:]
if device == 'auto':
    device = 'cuda' if torch.cuda.is_available() else 'cpu'
torch.set_num_threads(3)
model = Pop2PianoForConditionalGeneration.from_pretrained(root, local_files_only=True).eval().to(device)
extract = Pop2PianoFeatureExtractor.from_pretrained(root, local_files_only=True)
tokenizer = Pop2PianoTokenizer.from_pretrained(root, local_files_only=True)
samples, sr = sf.read(audio, dtype='float32', always_2d=True)
features = extract(samples.mean(axis=1), sampling_rate=sr, return_tensors='pt')
with torch.inference_mode():
    parts = [model.generate(input_features=chunk.to(device), composer='composer1',
                            do_sample=False, max_length=256).cpu()
             for chunk in features.input_features.split(8)]
    width = max(t.shape[1] for t in parts)
    tokens = torch.cat([torch.nn.functional.pad(t, (0, width - t.shape[1])) for t in parts])
midi = tokenizer.batch_decode(tokens, features)['pretty_midi_objects'][0]
midi.write(output)
