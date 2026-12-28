Feature: Purging messages
  Deleting a message takes it out of one thread. Purging removes it from
  wherever Shore keeps it, with all that Shore made of it, and can't be undone.
  A message of the user's goes with its replies: the two together are a turn.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"

  Rule: The user purges messages, a segment or everything since a time

    Scenario: A message of the user's is purged
      Given ada has replied to "Hello" and then to "Goodbye"
      When the user purges "Hello"
      Then "Hello" and the reply to it are gone
      And "Goodbye" and the reply to it stay

    Scenario: A reply is purged
      Given ada has replied to "Hello"
      When the user purges the reply
      Then it is gone with its tool calls and all its responses
      And "Hello" stays

    Scenario: A segment is purged
      Given "Garden" has an archived segment 2 with a handover
      When the user runs "shore segments purge 2" and confirms
      Then every message in the segment is gone, and so is its handover
      And the segment is still listed, as empty and kept out of ada's searches

    Scenario: All that was said since a time is purged
      Given ada has the threads "Garden" and "Roof", and the archived thread "Taxes"
      When the user runs "shore msg rollback '2026-12-09 14:30'" and confirms
      Then each turn that began at that time or later is gone from all three threads and their segments

  Rule: A purge follows a message to wherever Shore keeps it

    Scenario: The message is in other threads too
      Given ada has the thread "Roof", which was forked from "Garden" after "Hello"
      When the user purges "Hello" in "Garden"
      Then "Hello" is gone from "Roof" and from every segment too, with the reply to it

    Scenario Outline: What goes with a purged reply
      Given a reply of ada's <reply>
      When the user purges the reply
      Then <gone>

      Examples:
        | reply                                  | gone                                                    |
        | posted a message in another thread     | that message is deleted                                 |
        | sent a picture that nothing else shows | Shore's copy of the picture is deleted                  |
        | made a commit that hasn't been pushed  | the commit is undone, and git doesn't keep a copy of it |
        | was written in Claude Code or agy      | the sessions that hold the reply are deleted            |

    Scenario: The character has looked the message up since
      Given ada found "Hello" in its chat logs during a later reply
      When the user purges "Hello"
      Then what that search returned is emptied
      And the rest of the later reply stays

  Rule: The user is told what a purge couldn't take back

    Scenario: A commit has been pushed
      Given ada made a commit during a reply and pushed it
      When the user purges the reply
      Then ada's branch is back where it was before the reply
      And the commit stays on the remote
      And the user is given the command that takes it off there

    Scenario: The branch has moved on since the commit
      Given ada made a commit during a reply, and another was made after it
      When the user purges the reply
      Then the commit is left alone, and the user is told which one it is

    Scenario: What was purged may live on in what was written after it
      Given "Garden" has the segments 2 and 3, each with a handover
      And ada looked up a message of segment 2 in its chat logs during a later reply
      When the user purges segment 2
      Then the user is told that the later reply read it
      And that the handover of segment 3 may still tell of it

  Rule: Nothing is purged from the command line without the user's word

    Scenario: The user is asked first
      When the user runs "shore msg purge -1"
      Then the command asks whether to purge the message
      And it is purged only if the user answers "y" or "yes"

    Scenario: There is no terminal to ask on
      Given "shore msg purge -1" is part of a script that has no terminal
      When the script runs it
      Then the command fails, and says to confirm with "--yes" or to look first with "--dry-run"

    Scenario: The user looks first
      When the user runs "shore msg purge --dry-run -1"
      Then the command says how many messages would go from each thread and segment
      And it says how many sessions, pictures, commits and other things would go with them
      And it lists the commits that would be left, the later replies that read the messages and the handovers written since
      And nothing is purged
