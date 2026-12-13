# Cloud GPUs

Run [Parallax](ai-scouting.md) on GPUs rented on your team's own RunPod
account, with no computer of your own. An admin saves the team's keys once,
then presses **Start** on the GPU page at each event. Resonance rents the GPUs,
runs Parallax on them, and gives them back when the event is done.

RunPod bills your team directly, by the hour, only while a run is going.
Resonance doesn't charge anything.

## What you'll need

- **A RunPod account** with some credit on it, and an API key with read and
  write access (runpod.io → Settings → API Keys).
- **A Hugging Face token** (huggingface.co → Settings → Access Tokens, read).
  The same account must have access to
  [facebook/sam3](https://huggingface.co/facebook/sam3), which Parallax's
  tracker needs. Request it early: approval can take a while.
- **A The Blue Alliance read key** (thebluealliance.com/account → Read API
  Keys), to follow the event and find the match videos.
- **A Jev token** is optional. Without it, Parallax reads robot numbers with
  its own model on the GPU, which takes a few more minutes to set up.

## Save the keys

An admin enters them under **Settings → Cloud GPUs** and chooses **Check and
save**. You can also do this in the setup guide.

- Each key is checked with its service before it's saved.
- Keys are stored encrypted and never shown again. Settings only shows that a
  key is saved and its last four characters.
- The Hugging Face and The Blue Alliance keys are copied onto your team's GPUs,
  which only your RunPod account can reach. The RunPod key never leaves
  Resonance's runner.

## Start a run

On the **GPU** page, under **Cloud GPUs**, fill in **Start an event run**:

| Field | What |
| --- | --- |
| **Event key** | The event's key from The Blue Alliance, like `2026cocc`. It's the end of the event's address there. |
| **GPU** | Which GPU to rent, when there's a choice. |
| **How many** | One GPU takes about 7 minutes a match. A second one helps Parallax keep up with a busy schedule. |
| **Follow the event for (hours)** | How long Parallax keeps watching for new match videos. |

After you confirm, the GPUs start, Parallax sets itself up on them, and the
card shows the run's progress, each GPU, what it has cost so far, and when it
will give the GPUs back. Results reach the team board as matches finish.

Only admins can press **Start** and **Stop**.

## Stop a run

The run ends on its own when its hours are up and the last matches are done.
To end it early, press **Stop and give the GPUs back**. A match that's still
being analysed is lost.

## Safety nets

Rented GPUs cost money every hour, so Resonance watches for runs that get stuck:

- If Resonance's runner goes quiet for 30 minutes during a run, the GPUs are
  shut down with your RunPod key.
- A run still going 3 hours past its time is shut down the same way.
- **Stop** still works while the runner is offline: Resonance asks RunPod to
  shut the GPUs down directly.
- While a run is going, you can't remove the keys it needs or delete your team.

It's still worth a glance at your RunPod console after an event, to be sure
nothing is left running.
