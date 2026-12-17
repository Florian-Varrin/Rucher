# question

The agent handed in questions. They come before any other gesture.

<!-- next:questions -->

**Questions.** `agent_questions(name)` lists the open ones.

- **One at a time** (default): one `AskUserQuestion` per question, header `Q <n>/<total>`, question `Question <n>/<total>: <text>` with its context on a second line. Options: the recommendation suffixed `(Recommended)`, the alternatives, then **Later**; for an open question with no alternative, the recommendation, "I'll answer freely" and Later. Record each answer at once with `agent_answer(name, [{n, answer}])`, so a stop halfway loses nothing; `later` leaves a question open, and the next `/rucher:next` resumes at the first open one.
- **Text mode** (`--text`, "in text"): every open question in one block, answered in one message.

  ```text
  Questions of cache (5)

  1/5: Where does the cache key live?
       Recommended: Redis (A) · Alternatives: B) local memory, C) database
  ```

  The human replies like `1 A, 2 ok, 3 no: …, 4 later, 5 discuss`; `ok` or a question left out accepts the recommendation. Recap, then record every answer in one `agent_answer` call.

- **Discuss** (the question's "Chat about this", `discuss`, or free text asking to talk it over): record the answer `discuss`, give your view in a few lines (stakes, options, recommendation), then end your turn without `AskUserQuestion` until the human settles it. Then record the answer, call `agent_questions` and go on at its `next:` line.
