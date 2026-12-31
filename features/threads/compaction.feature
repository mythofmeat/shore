Feature: Compacting a thread
  A model can take in only so much at once. Compacting a thread moves its older
  turns into an archived segment and puts a handover in their place, which the
  character writes. A turn is one message of the user's and all that the
  character does in reply.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"

  Rule: Shore compacts a thread only when the user asks for it

    Scenario: A thread that is nearly full is left as it is
      Given the messages in "Garden" take nine tenths of the room they may have
      When the user sends a short message in the thread
      Then ada replies
      And every earlier turn is still in the thread

  Rule: Compacting archives the older turns and keeps the latest

    Scenario Outline: The user can say how many turns to keep
      Given "Garden" has 10 turns
      And compaction.keep_recent_turns is 2
      When the user runs "<command>"
      Then the oldest <archived> turns move into a segment
      And <kept> turns stay in the thread

      Examples:
        | command         | archived | kept |
        | shore compact   | 8        | 2    |
        | shore compact 5 | 5        | 5    |
        | shore compact 0 | 10       | 0    |

    Scenario: A thread with no more turns than are normally kept is archived whole
      Given "Garden" has 2 turns
      And compaction.keep_recent_turns is 2
      When the user compacts the thread without saying how many turns to keep
      Then both turns move into a segment

    Scenario Outline: There is nothing to archive
      Given "Garden" has <turns> turns
      When the user runs "<command>"
      Then Shore refuses because <reason>

      Examples:
        | turns | command         | reason                                        |
        | 0     | shore compact   | the thread is empty                           |
        | 2     | shore compact 2 | the thread has no more turns than are to stay |

    Scenario: A reply the user has not read stays in the thread
      Given the user has not read ada's last reply in "Garden"
      When the user compacts the thread, keeping no turns
      Then everything before that reply moves into a segment
      And the reply stays in the thread
      And the user is told that the unread reply was kept

    Scenario: A trial run changes nothing
      Given "Garden" has 10 turns
      When the user runs "shore compact --dry-run"
      Then the command says how many turns would be archived and how many kept
      And no handover is written
      And the thread stays as it was

    Scenario: Shore goes down while the turns are being moved
      Given the daemon stopped while it was moving turns out of "Garden"
      When the thread is next read
      Then each turn is either in the thread or in a segment, and none is lost or in both

  Rule: With a handover asked for, nothing is archived until it is written

    Scenario Outline: The handover can't be written
      Given the user has asked for "Garden" to be compacted
      When <problem>
      Then nothing is archived
      And the user is told that the handover could not be written, and why

      Examples:
        | problem                                         |
        | the model can't be reached                      |
        | the model refuses                               |
        | the answer is cut off at the output token limit |
        | the model's answer is empty                     |
        | the user pauses Shore before the model answers  |

    Scenario: The user writes in the thread meanwhile
      Given ada is writing the handover for "Garden"
      When the user sends "One more thing" in the thread
      Then "One more thing" is still in the thread once it is compacted

    Scenario: An older message changes meanwhile
      Given ada is writing the handover for "Garden"
      When the user edits a message that is to be archived
      Then nothing is archived
      And the user is told that older messages changed, and to compact the thread again

    Scenario: The thread is already being compacted
      Given ada is writing the handover for "Garden"
      When the user compacts "Garden" again
      Then Shore refuses because the thread is already being compacted
      And the user can compact another thread of ada's meanwhile

  Rule: The user can compact a thread without a handover

    Scenario: The older turns are archived at once
      Given "Garden" has 10 turns
      When the user runs "shore compact --no-handover"
      Then the oldest 8 turns move into a segment without waiting for a model
      And ada answers the next message from the 2 turns that were kept

    Scenario: The handover the thread had goes with the turns
      Given "Garden" opens with the handover of segment 0
      When the user compacts the thread without a handover
      Then the thread opens with no handover
      And the earlier one can still be read as the handover of segment 0

    Scenario: It works while Shore is paused
      Given Shore is paused
      When the user compacts "Garden" without a handover
      Then the older turns move into a segment

  Rule: Compacting a thread brings its system prompt up to date

    Scenario: A prompt file changed since the thread began
      Given ada's prompt file "MEMORY.md" was changed after the first message in "Garden"
      When the user compacts the thread, keeping 2 turns
      Then the next message in it is sent under a system prompt with "MEMORY.md" as it is now

  Rule: A message that would not fit is refused, and never cut

    Scenario: A message is sent to a full thread
      Given the next message would not fit in "Garden"
      When the user sends it
      Then Shore refuses because the thread is full, and says to compact it
      And nothing of the message is kept in the thread

    Scenario: The first message in a thread is sent however long it is
      Given "Garden" has no messages
      When the user sends a message longer than the thread has room for
      Then the message is sent to the model

    Scenario: Another reply is asked for in a thread that is past its room
      Given the messages in "Garden" up to the user's last one don't fit
      When the user regenerates ada's reply
      Then Shore refuses because the thread is full
