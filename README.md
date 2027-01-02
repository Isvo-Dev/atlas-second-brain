# Atlas

**Controlling your Second Brain.** One place on your own computer for everything you read, watch and hear: documents, articles, videos, podcasts and meeting notes. You ask in plain words, and Atlas answers from your own sources and shows the page it came from.

Version of 2 January 2027. This is an early test version.

## Watch Atlas

[![The film about Atlas: click to watch it](media/poster-2.jpg)](https://isvo-dev.github.io/atlas-second-brain/)

**[Watch the film about Atlas (3 minutes, 7 MB)](https://isvo-dev.github.io/atlas-second-brain/)** · [Download it](media/atlas-gift-2.mp4) · [Subtitles](media/atlas-gift-2.srt)

The film opens on a small page of its own. If it does not play there, use "Download it", press "View raw" and open the file on your computer.

About the film: the library in it is invented, made for the film. Waiting times are cut and some moments run faster; on the laptop it was filmed on, an answer takes about 20 seconds. The list of finds on the Research page was prepared for the film; in real use Atlas searches the internet for it. The music was written for this film.

## What Atlas is

- **A library.** Add files, web pages, videos, podcasts and meeting notes. The **Shelf** shows them all.
- **Answers with their source.** A chat uses only the sources of the workspace you are in. Below each answer stands the document, and a click opens it.
- **A Map.** See how your sources hang together, by person, company or idea.
- **Private first.** Your sources, your chats and the AI model are on your computer. Online services are off until you turn them on.

Atlas is built on the open-source program [AnythingLLM](https://github.com/Mintplex-Labs/anything-llm).

![An answer in Atlas. Below it stands the document it came from.](pictures/answer.png)

![The document opens beside the chat when you click the source.](pictures/source-open.png)

The pictures show an invented example.

## What you need

Atlas and everything it needs are free. Nothing on this list costs money.

- Windows 11, or a Mac with Apple Silicon. **The Mac version has not been tested yet.**
- 16 GB of memory is a good start. With 8 GB, Atlas chooses a smaller model.
- **15 GB of free disk space** (our estimate) and a good internet connection without a data limit.
- **Setup downloads the AI models:** about 3.7 GB with 16 GB of memory, 2.5 GB with 8 GB, and 6.4 GB with a graphics card of 10 GB or more. It also downloads the program parts: about 3.7 GB in the Atlas folder, and about 4.5 GB of download copies that the installers keep in your user folder. The three programs below come on top.
- Three free programs. Install them first:
  1. [Node.js](https://nodejs.org), version 22.13 or newer
  2. [Python 3.11.9](https://www.python.org/downloads/release/python-3119/). A newer Python does not fit. On that page, go down to "Files". Windows: take "Windows installer (64-bit)" and tick "Add python.exe to PATH" in its first window. Mac: take "macOS 64-bit universal2 installer".
  3. [Ollama](https://ollama.com/download), which runs the AI model. Its [terms](https://ollama.com/terms) are for people of 18 and older.

## Set up Atlas (once)

1. On this page, press the green **Code** button, then **Download ZIP**. The folder inside that ZIP has the name of the page with `-main` at the end.
2. Unpack it into a folder that you keep and that **no cloud service copies**. OneDrive often copies `Documents` and `Desktop`, and iCloud can do the same on a Mac. Then your files would go online, and Atlas can break.
   **Windows:** right-click the ZIP, choose **Extract All**, and type `C:\Atlas`. Keep the path this short: in a folder with a long path, the parts that read PDFs and Office files cannot be installed. **Mac:** put the folder into your home folder.
   The folder that holds `Setup Atlas.bat` is your Atlas folder. If Windows made one folder inside another, use the inner one.
3. **Windows:** double-click `Setup Atlas.bat`. If Windows shows a warning, choose **More info**, then **Run anyway**, if you downloaded the ZIP from this page yourself.
   **Mac:** open Terminal, type `bash `, drag `Setup Atlas.command` into the window and press Enter.
4. Setup asks which AI model to use. Press Enter to accept choice 1, the recommended one: a model that runs on your computer. The downloads can take a long time.
5. At the end setup asks whether to start Atlas now. Either answer is fine.

Setup offers two more choices. Choice 2, "Abliterated", also runs on your computer. **The safety limits of this model were removed. It can give harmful or wrong answers.** Choose it only if you know why you need it. Choice 3, "Sign in with ChatGPT", is for people who already run a ChatGPT gateway or have an OpenAI key. Atlas does not bring a gateway. **After choice 3 nothing answers yet:** finish it in Atlas under **Settings**, **Models**, and turn on online AI there. Then your questions and the passages found for them leave your computer, as described below.

Setup then asks whether to download a small speech model (Whisper tiny, about 75 MB, from Hugging Face). Say yes if you want to dictate, to talk with Atlas, or to add podcasts and sound files. Without it Atlas tells you that listening on this computer is not available, or that the speech model is missing.

If setup stops, for example because the internet connection failed, start it again. It continues and keeps what you already have.

## Use Atlas

- **Start:** double-click `Start Atlas.bat`. Atlas opens in your browser at http://127.0.0.1:3001.
- **Stop:** double-click `Stop Atlas.bat`.
- **Mac:** open Terminal, type `bash `, drag `Start Atlas.command` or `Stop Atlas.command` into the window and press Enter.
- **Desktop icon on Windows:** double-click `Create Desktop Shortcut.bat`. The icon opens Atlas in a window of its own (`Atlas App.bat`). Closing that window stops Atlas.

The first answer after a start is slower, because the model has to load.

## Your first five minutes

1. Start Atlas. It opens in your browser. Nothing is in it yet.
2. Make a workspace and give it the name of a subject, for example "Sleep". A workspace is a folder with its own chats.
3. Add a file that others may see: drop it on the page, or use **Add source**, then **File**. Start with a text or Word file. Wait until Atlas has read it. The first PDF or picture takes much longer, because the reading model is downloaded then (see its terms below).
4. Ask a question that only these files can answer. The first answer is slow.
5. Look below the answer: it names the file it came from. Click the source to open it. A text file is shown beside the chat. For a Word file, Atlas offers the original to download.
6. Open **Shelf** to see everything you added, and **Map** to see how your sources hang together.

If an answer names no source, Atlas found nothing in your files for it. Ask closer to the words of the document.

## Voice: Dictate, Listen and Talk

Atlas can listen to you and read its answers aloud. With online AI off, which is how Atlas starts, all of it happens on your computer.

**Two things to know before you use the microphone:**

- **Dictate sends your question by itself.** It writes your words into the message box, and after about three seconds without speech it sends everything that is in the box, also what you typed there. Pressing Dictate a second time sends as well. To make Dictate only write: **Settings**, **Appearance**, button **Chat**, switch "Auto-Submit Speech Input".
- **Talk keeps listening.** After each answer it opens the microphone again and sends your next question without a press. Turn that off under the small arrow beside Talk, "Listen again after each answer". Press Escape, or Talk again, to end the conversation and close the microphone.

| Button | What it does | What it needs | Where the sound or text goes |
|---|---|---|---|
| **Dictate**, in the message box | You speak, and Atlas writes your words into the box and then sends them, as described above. One recording can be up to 60 seconds | The speech model Whisper tiny, which setup offers, and a microphone | Nowhere. The recording is turned into text on your computer, kept in memory only and never saved |
| **Listen**, under an answer, in its "More" menu | Reads the answer aloud | A voice of your browser that runs on your computer. Windows brings such voices | Nowhere, while online AI is off |
| **Talk**, in the message box, or Ctrl+Shift+V | A spoken conversation: Atlas writes down your question, answers it in the chat, and reads the answer aloud. It sends your question after about a second of silence, so a long pause in the middle of a sentence cuts it there | Both of the above | Nowhere: it listens and speaks on your computer |

- **Microphone:** the first time, your browser asks whether Atlas may use the microphone. Allow it only when you want to speak. You can take the permission back in the browser's address bar. After you press Dictate or Talk, wait about a second until the microphone is ready, then speak.
- **When you turn on online AI,** Dictate uses your browser's own listening, and Listen may use an online voice of the browser. The browser can then send what you say, or the text that is read, to its maker. Talk goes on listening and speaking on your computer. If that is not possible, it asks before it uses the browser's listening.
- **Without the speech model,** Dictate and Talk say that listening on this computer is not available, because the speech model is missing. Typing still works. Run Setup Atlas again and say yes to the speech model.
- **Without a voice on your computer,** Atlas says that this computer has no voice of its own that Atlas can use. Install one in the settings of Windows or macOS, then open Atlas again. Dictate and typing still work. The Piper voice is not part of this copy.
- **Limits:** Whisper tiny is a small model. It is good in a quiet room; noise and names cause mistakes, so read what it wrote. Because Dictate sends by itself, a wrong word can go out before you see it: turn the sending off as described above if that matters to you. Voice was tried on Windows with Edge only.

## What needs a key of your own

Atlas works without any key: the AI model runs on your computer. Only online AI models and a few extra search services need a key, and you get it yourself from that service.

- **OpenAI, Anthropic (Claude) or Google (Gemini):** enter the key in **Settings**, **Keys and logins**, then turn on the switch for what it may do. A fourth way is a ChatGPT account, on the page **Settings**, **Models**. It needs a gateway program that you run yourself; Atlas does not bring one.
- A key is stored on your computer. On Windows it is locked to your Windows account. It is sent only to its own service, each time that service is used.
- **On a Mac, the page "Keys and logins" cannot save a key yet.**
- **Research** can also search OpenAlex (a larger search for papers) and YouTube once a key for them stands in the file `.env` in the server folder of Atlas. The Research page shows the exact line to add.

When an online model answers, this leaves your computer: your questions, the passages that Atlas finds with their file names, the earlier questions and answers of the chat with any pictures in it, the answer instructions of the workspace if it has any, and memories in use. Atlas shows this list before online AI is turned on. If a chat already holds answers of the local model, Atlas stops and asks for a yes before that chat goes to an online service. A new chat with an online model does not ask again.

## What leaves your computer, and when

Online AI, using the web, Research and Following are off until you turn them on.

| When | What goes out | To whom |
|---|---|---|
| Setup | Requests for program parts and for the AI models you chose. Nothing of yours | npm, PyPI, Ollama, Google (a browser for reading web pages), and Hugging Face if you say yes to the speech model |
| You add a web page, a video or a podcast by its address | The address | That website |
| You add a video | The names of GitHub projects that are mentioned in it | api.github.com |
| The first PDF or picture | A request for the reading model (Indra OCR). The document itself stays | Hugging Face |
| A video with sound, or a sound file | A request for a speech model, if the one it needs is not there. Videos and podcasts use Whisper tiny (75 MB), which setup offers. A sound file added as a document uses Whisper small (about 250 MB), which is fetched the first time. The recording itself stays | Hugging Face |
| Research, after you turned it on | Only the words you type. YouTube is also asked for the titles of videos that were found, without your words | Hacker News, dev.to, arXiv, Open Library, DOAJ, Apple Podcasts, YouTube, and OpenAlex if you added its key |
| Following, after you added something to follow | The addresses that you follow, again and again while Atlas is open | Those websites |
| Web search by the assistant, only in a workspace where you allowed it, and only after your yes to each request | The search words that Atlas shows you first, the number of results wanted, and the name "Atlas" with its version | You.com. If it fails, Atlas asks you again and then uses DuckDuckGo. No key is needed |
| The assistant opens a web page, with the same two conditions | The address that Atlas shows you first | That website |
| An online AI model, only after you entered a key and turned it on | See the list above | That service |
| Dictate or Listen, while online AI is on | What you say; the text that is read aloud, if the browser picks an online voice | The maker of your browser, or the voice service you chose |
| Another AI app, only for a workspace that you opened to it in Settings | The passages it finds there, and the answers | That app and its service |
| Tools that you connect yourself: tool servers (MCP), mail and calendar, databases, added skills, flows, online picture makers | What the tool is given. Atlas shows it and asks before each use; flows and picture makers ask at their own place. A database on your own computer does not ask | The service behind the tool |
| An AI model that you download later inside Atlas, after a click | A request for it. Nothing of yours | The publisher of the model |
| "Sync saved reels", only after you set up a relay of your own in Settings | A request for the videos waiting there | Your relay |

Every service that is contacted also sees your internet address. Atlas itself sends no usage statistics.

Unless a line above says otherwise, this stays on your computer: your files and their text, the search index, your chats, your notes, your settings and keys, your backups, and everything the local model reads and writes.

## Known limits: read this before you rely on it

- **Keep your original files.** A backup in Atlas (Settings, **Privacy and backup**) holds the text of your sources, and the same page can bring a backup back. Bringing one back is new: it replaces what is in Atlas now. So keep your own copies of files that matter.
- **The web only after your yes.** The assistant can search the web or open a web page only where you allowed it: in the settings of a workspace under **Skills**, and for normal chats in Settings under **Privacy and backup**. It is off at first. When it is on, Atlas shows the exact search words or the address before each request and waits for your answer.
- **Tools that you connect yourself ask too, but this is new.** Tool servers (MCP), mail and calendar, databases on other computers and added skills ask before each use. A database on your own computer does not ask. They do nothing until you set them up. This part was tested less than the rest.
- **A picture from a website is not loaded in an answer.** You see a box with its address and a button instead.
- **Temporary chat.** The button "Temporary chat" moves the text and the file of your question into a temporary chat. A file that Atlas already read in an ordinary chat stays in that chat. Atlas tells you so, and how to remove it there.
- **New and less tested:** the question before a web search, the page button beside an answer, backups with the text of sources, and the six features below.

This is an early version, made by one person with a lot of help from AI tools. Answers of an AI model can be wrong: check the source that Atlas shows. If a text must never leave your computer, do not put it into this version.

## Six new features, and what does not work well yet

These are results of small tests with made-up or public examples.

| Feature | What it does | Not good yet |
|---|---|---|
| Choose the AI model | Pick a local model or, after your yes, an online one, per chat | A yes stays valid for that chat. The online part was tried with a stand-in, not with a real service |
| Research a topic | Atlas looks for papers, books and articles on a topic and puts what you pick on a Shelf | Some ways of asking get no offer. YouTube search was not tried |
| Follow | Follow a YouTube channel, a newsletter or a podcast; new items arrive as sources | The hourly check was not watched over several hours |
| A summary you can question | The main points of a source, each with its place, and a chat with that one source | A page can lack its main point, and the summary paragraph itself is not checked and can be wrong |
| Map by entity and idea | The Map links sources by the people, companies and ideas in them, and says why | About one idea link in four was wrong in tests, and a contradiction is often shown as agreement |
| Ask your meetings | Add meeting transcripts to a workspace and ask what was decided | Reasons for decisions are rarely found. Some questions shown as still open had been answered later (3 of 5). Words of a deleted meeting can stay in a search file on your computer |

## Where your data is

Your documents, chats and settings are inside the Atlas folder, in `.local` and in `anything-llm/server/storage`. The AI models are there too. Only the download copies that the installers keep are in your user folder. If you remove a source from a workspace, Atlas no longer uses it in answers there, but the file and its text can stay in this folder: in `.local/atlas-vault`, and in `documents`, `vector-cache` and the search index inside `anything-llm/server/storage`. **If you delete the Atlas folder, you delete your documents and chats too.** Do not send this folder to anyone.

## If something does not work

- **"Node.js", "Python" or "Ollama" was not found:** install it, then start setup again.
- **Setup stops and says "Setup is incomplete. The scan, Office and speech readers did not install":** the internet connection failed, or the folder path is too long. Move the Atlas folder to `C:\Atlas` and start setup again. It continues and keeps what you already have.
- **Start says that a port "is used by another program":** another program uses an address that Atlas needs. Atlas did not start. Close that program, then start Atlas again.
- **Atlas does not start:** look at the newest file in `.local/logs`. On a Mac this folder is hidden: press Cmd+Shift+. (full stop) in Finder to see it.
- **The model is missing:** start Ollama once, then run setup again.
- **Videos have no transcript or pictures:** this needs two more programs. On Windows, run `winget install Gyan.FFmpeg` and `winget install yt-dlp.yt-dlp` in a terminal. On a Mac with [Homebrew](https://brew.sh): `brew install ffmpeg yt-dlp`.

## What you may do with Atlas

- **The parts written for Atlas** are under the MIT License, Copyright (c) 2026 Isvo-Dev. You may use, copy, change and pass them on, as long as the notice in the file `LICENSE` stays with them.
- **Not under that licence:** the film and its music, the pictures in the folders `media` and `pictures`, and the Atlas icon. You may watch and show them, but please do not reuse them elsewhere.
- **AnythingLLM**, which Atlas is built on, stays under its own MIT License. Nothing here limits your rights to it.
- **Reading PDFs and pictures** uses a model called Indra OCR by Datalab. This includes normal PDFs with text, not only scans. It is free for personal use and research. If you, your employer or a company you belong to earned more than 5 million US dollars last year, or raised more than that, you may not use it for work without a licence from [Datalab](https://www.datalab.to). Anyone who offers something that competes with Datalab may not use it at all. It is downloaded the first time Atlas reads a PDF or a picture. Its [full terms](https://huggingface.co/datalab-to/indra-ocr/blob/main/LICENSE) also ask for credit when you use or pass on text that it read: name Datalab, link to the [model](https://huggingface.co/datalab-to/indra-ocr) and include a copy of the terms. The same terms then apply to that text.


## Licences

The parts written for Atlas: MIT License, see `LICENSE`. Atlas is built on [AnythingLLM](https://github.com/Mintplex-Labs/anything-llm) by Mintplex Labs Inc., under the MIT License. See `anything-llm/LICENSE`. The licences of all other parts in this folder are in `THIRD-PARTY-NOTICES.txt`. Keep that file with the copy. The fonts have their licences next to them in `anything-llm/frontend/public/fonts`. Programs and models that setup downloads have their own licences.
