# Zoom Transcript Converter

The Zoom Transcript Converter cleans batches of Zoom `.vtt` and `.txt` exports directly in the browser. Choose or drop up to 100 files (10 MiB each, 50 MiB total), choose DOCX, TXT, or both, then download the completed file or ZIP archive.

DOCX is the default output. When one output is produced it downloads directly; two or more outputs are packaged as `zoom-transcripts-cleaned.zip`.

## Cleanup settings

Participant-name replacement is on by default. It finds an identifier such as `P42` in each source filename and uses that identifier for recognized speakers. `JaeWon Kim` and `Thea Klein-Balajee` are preserved by default; edit the comma- or line-separated keep-name list as needed. If a filename has no participant ID, names remain unchanged and the completed file reports a warning.

Merging consecutive turns and timestamps are also on by default. Merging retains the first timestamp and joins text with one space. The tool does not add punctuation or rewrite language.

## Parsing and limits

The tool accepts ordinary Zoom-style VTT cues, including voice tags, speaker prefixes, optional cue identifiers, multiline cue text, and common plain-text speaker/timestamp patterns. Unlabeled plain-text paragraphs remain in the transcript as `Transcript` turns. It does not accept SRT, transcribe audio, perform OCR, translate, summarize, correct grammar, or infer missing speakers.

Files are decoded locally with UTF-8 first and Windows-1252 fallback. A batch is limited to 5,000,000 decoded code units per file, 20,000,000 overall, and 100,000 parsed turns. Failed files do not prevent other files from completing.

## Privacy

Your transcripts and cleaned files stay in this tab and are not stored. The tool does not upload, retain, or send transcript content; closing or resetting the batch clears its generated download objects.
