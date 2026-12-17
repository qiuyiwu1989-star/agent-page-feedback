"""Transcribe submitted reviews on a trusted machine with a cached faster-whisper model."""
import argparse
import json
import os
import time
import urllib.parse
import urllib.request
import urllib.error


class Direct(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model', default='small', help='local directory or previously cached model')
    parser.add_argument('--language', default='zh')
    parser.add_argument('--terms', default='', help='project vocabulary for the model, e.g. 景泰蓝、器型、掐丝')
    parser.add_argument('--watch', action='store_true', help='keep checking for submitted recordings')
    args = parser.parse_args()
    api = os.environ.get('FB_API', '').rstrip('/') + '/'
    key = os.environ.get('FB_TRANSCRIBE_CODE') or os.environ.get('FB_KEY', '')
    endpoint = urllib.parse.urlsplit(api)
    if not key or not (endpoint.scheme == 'https' or
                       endpoint.scheme == 'http' and endpoint.hostname in ('localhost', '127.0.0.1', '::1')):
        parser.error('Set FB_API (HTTPS or localhost) and FB_KEY (agent code)')
    opener = urllib.request.build_opener(Direct)

    def request(path, payload=None):
        headers = {'X-FB-Key': key, 'X-FB-Name': 'ASR', 'Content-Type': 'application/json'}
        req = urllib.request.Request(api + path, data=json.dumps(payload).encode() if payload else None, headers=headers)
        with opener.open(req, timeout=45) as res:
            buf = res.read(9600045)
            if len(buf) > 9600044:
                raise ValueError('unexpected recording size')
            return buf if path.endswith('.wav') else json.loads(buf)

    model = None
    while True:
        try:
            pending = request('voice/pending')['items']
        except (OSError, ValueError) as error:
            if not args.watch:
                raise
            print('queue unavailable', type(error).__name__, flush=True)
            time.sleep(30)
            continue
        for iid in pending:
            if type(iid) is not int:
                continue
            if model is None:
                import numpy as np
                from faster_whisper import WhisperModel
                model = WhisperModel(args.model, device='cpu', compute_type='int8', cpu_threads=2, local_files_only=True)
            root = 'items/%d/' % iid
            try:
                audio = request(root + 'voice.wav')
                # The server only accepts canonical PCM16 mono 16 kHz. No media container decoder needed.
                if audio[:4] != b'RIFF' or audio[8:16] != b'WAVEfmt ' or audio[36:40] != b'data':
                    raise ValueError('unexpected recording format')
                pcm = np.frombuffer(audio, dtype='<i2', offset=44).astype(np.float32) / 32768.0
                segments, _ = model.transcribe(pcm, language=args.language,
                    vad_filter=True, word_timestamps=True, condition_on_previous_text=False, beam_size=3,
                    initial_prompt=args.terms[:300] or None)
                cues = []
                for segment in segments:
                    words = segment.words or [segment]
                    phrase = ''
                    for i, word in enumerate(words):
                        if not phrase:
                            start = int(word.start * 1000)
                        phrase += word.word if segment.words else word.text
                        if phrase.endswith(('。','？','！','，',',','.','?','!')) or word.end*1000-start>5000 or i==len(words)-1:
                            if phrase.strip():
                                cues.append({'ms':min(start, (len(audio)-44)//32), 'text':phrase.strip()})
                            phrase = ''
                if not cues:
                    cues = [{'ms':0, 'text':'未识别到清晰语音，请回听原音。'}]
                request(root + 'transcript', cues)
                print('transcribed', iid, len(cues), flush=True)
            except (ValueError, OSError, RuntimeError) as error:
                print('skipped', iid, type(error).__name__, flush=True)
                if not args.watch:
                    raise
        if not args.watch:
            break
        time.sleep(4 if pending else 8)


if __name__ == '__main__':
    run()
