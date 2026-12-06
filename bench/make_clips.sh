#!/bin/bash
# Patient utterances for the latency test, made with macOS voices (no API calls). Output: 16 kHz mono WAV.
set -e
cd "$(dirname "$0")/clips"
mk(){ say -v "$1" -r 170 -o "$2.aiff" "$3"; ffmpeg -loglevel error -y -i "$2.aiff" -ar 16000 -ac 1 "$2.wav"; rm "$2.aiff"; }
mk Lekha hi_fever    "मुझे तीन दिन से बुखार है और सिर में बहुत दर्द हो रहा है"
mk Lekha hinglish    "Doctor, mujhe kal raat se stomach pain hai, aur acidity bhi ho rahi hai"
mk Geeta te_cough    "నాకు వారం రోజులుగా దగ్గు ఉంది, రాత్రి పూట ఎక్కువగా వస్తోంది"
mk Rishi en_knee     "I have had pain in my right knee for two weeks, it gets worse on the stairs"
mk Soumya kn_head    "ನನಗೆ ಎರಡು ದಿನದಿಂದ ತಲೆನೋವು ಇದೆ"
ls -1
