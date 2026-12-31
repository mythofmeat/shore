Feature: What can be done to a message
  Each message in the thread view has actions of its own, and a reply can be
  asked for again. Each answer to the same message is one of its responses, of
  which one is active: the one in the thread and what the model is sent.

  Background:
    Given the web client is open on the character "ada"
    And the thread "Garden" is open

  Rule: The actions depend on whose message it is and where it stands

    Scenario Outline: What a message offers
      When the user points at <message>
      Then it offers <actions>

      Examples:
        | message                         | actions                                         |
        | a message of the user's         | Copy, Edit and Delete                           |
        | ada's last reply                | Copy, Edit, Regenerate, Another take and Delete |
        | an earlier reply of ada's       | Copy, Edit and Delete                           |
        | a message in an earlier segment | Copy                                            |

    Scenario: The actions on a phone
      When the user opens the menu beside a message's name on a phone
      Then it has the same actions as on a computer

  Rule: Any message can be edited, the user's and the character's

    Scenario: Saving an edit
      When the user changes the words of a message and saves
      Then the thread shows the new words

    Scenario: Editing the message the last reply answers
      Given ada has answered the user's last message
      When the user edits that message and presses "Save and regenerate"
      Then the message has the new words
      And ada answers it afresh

    Scenario: Shore refuses the edit
      When the user saves an edit that Shore refuses
      Then the user is told why
      And the editor stays open with the new words

    Scenario: Leaving the editor
      When the user presses Esc or Cancel in the editor
      Then the message keeps its words

  Rule: Nothing is removed until the user has confirmed it

    Scenario: Choosing Delete on a message
      When the user chooses Delete on a message
      Then the user is asked whether to delete it, to purge it or neither
      And the message stays until one is chosen

    Scenario: What a deletion did to the workspace
      Given ada changed 3 files in its last reply, and one of them has been changed again since
      When the user deletes the reply and confirms
      Then the user is told that 2 workspace files were restored, and which one was left as it is

    Scenario Outline: Choosing Purge
      When the user chooses Purge on <what>
      Then the user is told what will be gone for good, <reach>, and asked to confirm

      Examples:
        | what                    | reach                                          |
        | a reply                 | with its tool calls and pictures               |
        | a message of the user's | with the replies up to the user's next message |

    Scenario: Choosing Roll back
      When the user chooses Roll back in the thread's menu
      Then the user is asked from what time on, and warned that it covers all of ada's threads

    Scenario: What a purge has done
      When the user has confirmed a purge
      Then a list says how many messages went from each thread, and what else was removed with them
      And it names the commits that had been pushed and were left alone, with how to revert them
      And it leads to the threads with later turns that had read what was purged

  Rule: A reply can be asked for again, and every response is kept

    Scenario: Choosing Regenerate
      When the user chooses Regenerate on ada's last reply
      Then a new response is written in its place at once, with nothing to fill in or confirm
      And the user can go back to the response before

    Scenario: Choosing Another take
      When the user chooses Another take on ada's last reply
      Then the user can say what was wrong with the reply before a new response is written
      And they are told that saying so marks the reply as disliked

    Scenario: Going between responses
      Given ada's last reply has 3 responses, and the third is active
      When the user goes to the response before
      Then the second response is active and shown, as 2 of 3

    Scenario: Choosing among all the responses
      Given one of a reply's responses failed partway through
      When the user opens the list of responses from their count
      Then each is listed with its time, and the active and the failed one are marked as such
      And choosing one makes it active

    Scenario: Responses wait for a reply on its way
      Given ada is writing a reply, and an earlier reply in "Garden" has 2 responses
      When the user looks at the earlier reply
      Then the arrows, the arrow keys and the list of responses don't go to its other response until ada has finished

  Rule: The user can say what they think of a reply, or of words in it

    Scenario: Choosing Like on a reply
      When the user presses Like on a reply
      Then the reply is marked as liked
      And a place opens where the user can say why, with tags or in words

    Scenario: Taking the mark back
      Given the user has liked a reply
      When the user presses Like again
      Then the mark is gone

    Scenario: Marking some of the words
      When the user selects words in a reply and presses Dislike
      Then those words are marked as disliked and highlighted in the reply
