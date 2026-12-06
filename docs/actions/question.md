# question

The agent handed in questions. They come before any other gesture.

<!-- next:questions -->

**Questions.** `agent_questions(name)` lists the open ones.

- **Default, one at a time:** one `AskUserQuestion` call per question. Header `Q <n>/<total>`, question `Question <n>/<total>: <text>`, plus its context on a second line. Options: the recommendation first, suffixed `(Recommended)`, then the alternatives, then **Later**; free text stays possible. For an open question with no alternative, the options are the recommendation, "I'll answer freely" and Later. Record each answer at once with `agent_answer(name, [{n, answer}])`; Later records the answer `later`, which leaves the question open. When the human stops, the rest stays open too, and the next `/rucher:next` resumes at the first open question with the same numbering.
- **Text mode,** on `--text` or "in text": show every open question in one block, then let the human answer in one message.

  ```text
  Questions of cache (5)

  1/5: Where does the cache key live?
       Recommended: Redis (A) · Alternatives: B) local memory, C) database
  ```

  The human replies like `1 A, 2 ok, 3 no: …, 4 later`. `ok`, or a question left out, accepts the recommendation; `later` leaves it open. Recap, then record every answer in one `agent_answer` call.
