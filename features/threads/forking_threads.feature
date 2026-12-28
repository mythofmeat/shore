Feature: Forking threads
  A fork is a copy of a thread, or of its last turns, under an ID of its own. It
  lets the user try another way on without touching the thread it came from.

  Background:
    Given the character "ada"
    And ada has a thread "Garden" with 10 turns

  Rule: A fork is a copy that goes its own way

    Scenario: The whole thread is copied
      When the user forks "Garden" as "garden-b"
      Then "garden-b" has the 10 turns
      And "Garden" is as it was

    Scenario: Only the last turns are copied
      When the user runs "shore thread fork garden-b --from garden --turns 3"
      Then "garden-b" has the last 3 turns, with the tool calls made in them

    Scenario: More turns are asked for than there are
      When the user forks "Garden", keeping the last 50 turns
      Then the fork has all 10 turns

    Scenario: The two go on independently
      Given the user forked "Garden" as "garden-b"
      When the user sends "Let us try squash instead" in "garden-b"
      Then the message is not in "Garden"

    Scenario: The thread is archived
      Given "Garden" is archived
      When the user forks "Garden" as "garden-b"
      Then "garden-b" has the 10 turns, and the user can write in it
      And "Garden" stays archived

    Scenario: A fork says where it came from
      Given the user forked "Garden" as "garden-b"
      When the user runs "shore thread"
      Then "garden-b" is listed as forked from "garden"

  Rule: A fork goes on under the same conditions as its source

    Scenario: The settings of the thread are copied
      Given "Garden" is in the project "House" and has a model and an effort of its own
      When the user forks "Garden"
      Then the fork is in "House" and has the same model and effort

    Scenario: The system prompt is copied as it was
      Given a file in ada's prompt was changed after the first message in "Garden"
      When the user forks "Garden"
      Then the fork's next message is sent under the system prompt that "Garden" has

    Scenario: The fork of a compacted thread opens with the same handover
      Given "Garden" opens with a handover
      When the user forks the whole of "Garden"
      Then the fork opens with that handover

    Scenario: A fork of the last turns has no handover
      Given "Garden" opens with a handover
      When the user forks "Garden", keeping the last 3 turns
      Then the fork opens with no handover

    Scenario Outline: What marks the thread itself is not copied
      Given "Garden" <has a mark>
      When the user forks "Garden"
      Then the fork <is without it>

      Examples:
        | has a mark                | is without it          |
        | is pinned                 | is not pinned          |
        | is hidden                 | is not hidden          |
        | was started by a reminder | is not shown as a wake |

  Rule: A fork is refused rather than made in part

    Scenario Outline: The fork can't be made
      When the user runs "<command>"
      Then Shore refuses because <reason>
      And no thread is made

      Examples:
        | command                                            | reason                                |
        | shore thread fork ../b --from garden               | the ID is not valid                   |
        | shore thread fork main --from garden               | a live thread has that ID             |
        | shore thread fork garden-b --from pond             | there is no thread "pond"             |
        | shore thread fork garden-b --from garden --turns 0 | the number of turns must be 1 or more |

    Scenario: The character's threads are being compacted
      Given turns are being moved out of one of ada's threads
      When the user forks "Garden"
      Then Shore refuses for now, and says to try again once that has finished

    Scenario: Shore stops partway through a fork
      Given the daemon stopped while it was forking "Garden" as "garden-b"
      When Shore starts again
      Then "garden-b" is either there with everything it was to have, or not there at all
      And "Garden" is as it was
