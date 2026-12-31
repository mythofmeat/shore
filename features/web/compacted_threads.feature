Feature: Compacting a thread in the web client
  Compacting moves a thread's older turns out of what the model is sent, into a
  segment that can still be read. Usually the character writes a handover, a
  summary that takes their place at the start of the thread.

  Background:
    Given the web client is open on the character "ada"
    And the thread "Garden" is open

  Rule: The user can see how full a thread is

    Scenario: How full the open thread is
      Given the messages in "Garden" take up 60% of the room for them
      When the user looks at the top bar on a computer
      Then it says that the context is 60% full, and leads to the dialog that compacts the thread

  Rule: The user can compact a thread whenever nothing else is going on in it

    Scenario: The handover is written in the background
      When the user compacts "Garden" with a handover
      Then the dialog closes, and a notice in the thread says that ada is writing the handover
      And the user is told how many turns were compacted, once it is done

    Scenario: The user has gone to another thread in the meantime
      Given ada is writing the handover of "Garden" and the user has opened the thread "Roof"
      When the compacting is done
      Then the user is told how many turns were compacted, and that it was in "Garden"

    Scenario: What the user can ask of a compaction
      When the user opens the dialog that compacts "Garden"
      Then they can say what the handover is to focus on and how many turns are to be kept
      And they can do without a handover

    Scenario Outline: Compacting has to wait
      Given <state>
      When the user opens the dialog that compacts "Garden"
      Then compacting can't be started yet

      Examples:
        | state                                  |
        | ada is writing a reply in "Garden"     |
        | "Garden" is already being compacted    |
        | the web client has lost its connection |

  Rule: What was compacted can still be read

    Background:
      Given the older turns of "Garden" have been compacted into a segment

    Scenario: The start of a compacted thread
      When the user opens "Garden"
      Then the thread starts with a way to the segment before it and with the handover, folded
      And the handover can be edited there, or taken away by saving it with no words

    Scenario: A compacted thread that has no handover
      Given the turns were compacted without a handover
      When the user opens "Garden"
      Then the thread offers to add a handover where one would stand

    Scenario: Reading an earlier segment
      When the user opens the segment
      Then its messages are shown, and can only be read
      And the user can go to the segments before and after it, or back to the current messages

    Scenario: The thread goes on while the user reads a segment
      Given the user is reading the segment
      When a reply arrives in "Garden"
      Then the view stays on the segment and says that there are new messages

    Scenario: Sending a message from a segment
      Given the user is reading the segment
      When the user sends a message
      Then the view goes back to the current messages, where the message is
