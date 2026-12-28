Feature: Interrupted and failed replies
  A reply fails when its model breaks off or can't be reached, and trying again
  doesn't help. A reply is stopped by the user, by a new message or by a change
  to its thread, and left unfinished when the daemon goes down partway.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"

  Rule: A reply that fails is kept as far as it got

    Scenario: The reply fails in the middle of its words
      Given ada has thought and written "Water the" in a reply
      When the reply fails
      Then the thinking and "Water the" are kept as a reply that failed, with the reason
      And everyone who has the thread open is told the reason

    Scenario: The reply fails before anything is written
      Given the model has sent nothing yet
      When the reply fails
      Then no reply is kept
      And the user's message is still the last one in the thread

    Scenario: The reply fails after a tool has run
      Given ada has used a tool in a reply and is writing again
      When the reply fails
      Then the call and its result are kept, and what ada wrote after them is kept as failed
      And a file the tool changed stays changed

    Scenario: The reply fails in the middle of a tool call
      Given ada is writing a tool call
      When the reply fails
      Then the unfinished call is kept with the failed reply, and never runs
      And the model isn't sent it with later messages

    Scenario: The user goes on after a failed reply
      Given ada's reply failed after "Water the"
      When the user sends "Go on"
      Then the model is sent "Water the" with a note that the reply was cut short there

  Rule: A reply that is stopped loses the words it was writing

    Scenario: The user stops a reply
      Given ada is writing a reply to "Hello" and has used no tools
      When the user stops the reply
      Then it ends at once, for everyone watching it
      And nothing of it is kept
      And "Hello" is still the last message in the thread

    Scenario: The user stops a reply that has used a tool
      Given ada has used a tool in a reply and is writing again
      When the user stops the reply
      Then the call and its result are kept, and what ada wrote after them is not

    Scenario: The user stops a reply while a tool runs
      Given ada has called two tools in a reply, and only the first is done
      When the user stops the reply
      Then both calls are kept, the first with its result
      And the second has an error as its result, which says that the reply ended before it returned one

    Scenario: The user presses Ctrl+C in the command line
      Given the user has run "shore msg send Hello", and the reply is being printed
      When the user presses Ctrl+C
      Then the daemon stops the reply too

    Scenario Outline: The user changes a thread in the middle of a reply
      Given ada is writing a reply in "Garden", and the reply before it has 2 responses
      When the user runs "<command>"
      Then the reply is stopped, and what ada was writing isn't kept
      And whoever was watching it sees that it was stopped, not that it failed
      And the change is made

      Examples:
        | command                         |
        | shore msg edit -2 'Hello again' |
        | shore msg delete -2             |
        | shore msg alt prev --ref -2     |
        | shore msg purge --yes -2        |

  Rule: A reply that the daemon left unfinished can be continued

    Scenario: The daemon goes down in the middle of a reply
      Given the daemon was killed while ada was writing a reply in "Garden"
      When Shore starts and the user opens "Garden"
      Then the tool calls that ada had finished are there with their results
      And the thread ends with a note that Shore stopped partway through the reply

    Scenario: The daemon goes down while a tool runs
      Given the daemon was killed while a tool of ada's was running in "Garden"
      When Shore starts and the user opens "Garden"
      Then the call has an error as its result, which says that a restart interrupted it
      And the note about the reply comes after it

    Scenario: The user has the character go on
      Given "Garden" ends with the note about an unfinished reply
      When the user clicks "Continue response"
      Then the model is sent the thread as it was kept, with the note at its end
      And no message is added for the user
      And what ada writes and the tools it uses are added after the note
