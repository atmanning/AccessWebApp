# Learn Access

Guided Access lessons inside Access Web, with classes, teacher monitoring and quizzes.

## For teachers

1. **Become a teacher.** Admins always can. Otherwise set `TEACHER_EMAILS` (for example `*@yourschool.edu`) or have an
   admin add you: open any class's **Settings** → *Teachers (site admin)*.
2. **Create a class.** Home → **🎓 Learn Access** → *New class*. You get a six-character join code.
3. **Choose settings before students join.**
   - *Difficulty*: **Starter** shows every click; **Core** shows the goal, with "Show me how" on request (counted as a
     hint); **Challenge** shows goals only and adds bonus steps. Override it per student on the **Students** tab to
     differentiate.
   - *Lessons*: projects and checkpoint quizzes are on by default; add the three **challenge projects** for students who
     are ready (they give step goals only, never clicks).
   - *Rules*: hints, unlock in order, quiz retakes (the best score counts; Discussion insights always uses first tries),
     pass mark, leaderboard (first names and XP only; off by default).
4. **Students join.** They go to `/learn`, sign in or register, and type the code. **Show to class ⤢** puts the code on
   the projector.
5. **During class.** The dashboard refreshes every 20 seconds. *Overview* shows who's working now, who's below the pass
   mark, and the three hardest questions so far.
6. **Before the next class.** Open **Discussion insights**:
   - Questions are ranked by first-try accuracy. Each shows how answers were spread, the most common wrong answer, and a
     **talking point** that explains the misunderstanding behind it.
   - **Confidently wrong** answers (the student chose "Certain") point to a misconception worth discussing as a class.
     Lucky guesses (correct but "Just guessing") point to shaky understanding.
   - **Concept mastery** groups questions by idea (Data types, Primary keys, Query criteria…).
   - **Where students got stuck** lists steps with the longest times and most hints, which make good quick demos.
   - **How it felt** collects students' reflections ("What's still confusing?").
7. **Check individual work.** On **Progress**, click a cell for step-by-step times and hints, quiz attempts and the
   reflection. *Open their database* shows the student's lesson copy (view only; it's shared with you automatically).
   *Reset lesson* lets a student redo it.
8. **Grades.** *Grades (CSV)* downloads one row per student: level, XP, lessons completed, and per lesson the steps done
   and the best quiz score.

### What students see

A lesson map with units, an XP bar and level (Data Rookie → Access Ace), badges, a day streak, and a big "Continue"
button. Each project opens a fresh copy of the Paws & Claws Pet Rescue database with the **Coach** beside it: the story,
the current step, Hint / Show me how / Check my work, and automatic ticks with confetti. After the steps come a quiz
(answer, then "How sure are you?") with explanations, and a reflection only the teacher sees. Their lesson databases
stay in *My databases*.

## For developers

| File | What it is |
| --- | --- |
| `shared/learn/types.ts` | Lesson, step, check, question and class-settings types |
| `shared/learn/curriculum.ts` | The units, lessons, steps and quizzes (plain data) |
| `shared/learn/starter.ts` | The Pet Rescue database at each stage (`basics` → `queries`) |
| `shared/learn/checks.ts` | `evaluateCheck(check, doc, uiEvents)`, used by the Coach and by the server |
| `shared/learn/progress.ts` | XP, levels, badges, streaks (worked out from stored progress, never stored) |
| `server/src/learn.ts` | `/api/learn`: classes, joining, steps (re-checked against the saved database), quizzes, dashboard, CSV |
| `web/src/learn/` | Learn pages, Coach panel, quiz, teacher dashboard |
| `web/src/learn/events.ts` | The interface events the ribbon and workspace report while a lesson is open |

### Adding a lesson

1. Add an entry to `LESSONS` in `curriculum.ts` (in the order students meet it), with a unique `id`, a `unit`, a `kind`
   (`guided`, `challenge` or `checkpoint`) and a `starter` stage.
2. Write steps: `goal` for everyone, `how` (clicks, one per line) for Starter and "Show me how", a `hint`, an optional
   `why`, and a `check`. Use `levels: ["challenge"]` for bonus steps.
3. Checks: `ui` (a ribbon tab, command label, view or the File menu), `table`, `field` (type, key, required, size,
   default), `rows` (count, `where`, `filled`), `relationship` (enforce, cascade), `query` (name, tables, fields,
   criteria as a regular expression, sort), `form` (source, title), `report` (source, group), or `all` of several.
4. Quiz questions need ids that are never reused (answers are stored by id). Add `misconceptions` for wrong options:
   that text is what teachers see as the talking point.
5. Run `npm test`: `server/test/learn.test.ts` checks ids are unique, starter databases are valid, and no step is
   already done in its starter database.

Data lives in tables `classes`, `class_members`, `teachers`, `learn_progress`, `learn_attempts`, `learn_answers`,
`learn_reflections` and `learn_days` (migration 15).
