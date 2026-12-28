Feature: Regenerating replies
  The user can have the last reply written again. Every reply to the same
  message is one of its responses, and one of them is active: the one that is
  in the thread and that the model is sent with later messages.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"

  Rule: Regenerating answers the user's last message again

    Scenario: The user regenerates the last reply
      Given ada has replied "In the south bed" to the user's last message
      When the user regenerates the reply
      Then the model is sent what it was sent for the first response, and nothing of that response
      And the new response is active
      And "In the south bed" is kept as an earlier response

    Scenario: The user's last message has no reply
      Given the user stopped the reply to their last message before a tool had run
      When the user regenerates
      Then ada writes a first response to the message

    Scenario: The reply to be replaced used a tool
      Given ada called a tool between the words of its last reply
      When the user regenerates the reply
      Then the earlier response is kept with its thinking and words, but without the tool call

    Scenario: The reply to be replaced was continued after a restart
      Given a restart cut off ada's last reply after "Let me look", and ada then went on with "Bed 3"
      When the user regenerates the reply
      Then the earlier response is kept with both "Let me look" and "Bed 3"

    Scenario: An instruction was added after the reply
      Given the user has added the instruction "Answer in French" since ada's last reply
      When the user regenerates the reply
      Then the model is sent what it was sent for the first response, without the instruction
      And the instruction is kept after the new response, for the user's next message

    Scenario: An instruction was added to a message that has no reply
      Given the user stopped the reply to their last message, and has then added the instruction "Answer in French"
      When the user regenerates
      Then the model is sent the message and the instruction
      And ada's response comes after them

  Rule: The user can say how the next response is to differ

    Scenario Outline: The user says what was wrong
      When the user runs "shore msg regen <what was wrong>"
      Then the active response is marked as disliked, with that <kind>
      And the model is sent the earlier responses with their marks, and the <kind>
      And it is told to reply as if for the first time

      Examples:
        | what was wrong      | kind   |
        | --reason 'Too curt' | reason |
        | --tag repetitive    | tag    |

    Scenario: The user asks for something else without a reason
      When the user runs "shore msg regen --another-take"
      Then the model is sent the earlier responses with their marks, and asked for a different take
      And no response is marked as disliked

    Scenario: The earlier responses are in view for one response only
      Given ada has written a second response as another take
      When the user sends their next message
      Then the model is sent the second response, but not the first or what the user asked for

    Scenario: A reason needs a reply to be about
      Given the user's last message has no reply
      When the user regenerates with the reason "Too curt"
      Then Shore refuses because there is no reply to give a reason about

  Rule: A response that comes to nothing leaves the one before it in place

    Scenario Outline: The new response is never written
      Given ada has replied "In the south bed" to the user's last message
      And the user has asked for the reply again
      When <what happens>
      Then "In the south bed" is still the active response, and the only one

      Examples:
        | what happens                                      |
        | the new response fails before anything is written |
        | the user stops it before a tool has run           |

    Scenario: The new response fails partway
      Given ada has replied "In the south bed" to the user's last message
      And the user has asked for the reply again
      When the new response fails after "In the"
      Then "In the" is the active response, marked as failed with the reason
      And "In the south bed" is kept as an earlier response

  Rule: The user can make any response of a reply the active one

    Scenario Outline: The user chooses a response of the last reply
      Given ada's last reply has 3 responses, and the second is active
      When the user runs "shore msg alt <which>"
      Then the <chosen> response is active

      Examples:
        | which | chosen |
        | prev  | first  |
        | next  | third  |
        | first | first  |
        | last  | third  |
        | 3     | third  |

    Scenario: There is no response to go on to
      Given ada's last reply has 3 responses, and the third is active
      When the user runs "shore msg alt next"
      Then the third response stays active

    Scenario: The user chooses a response that isn't there
      Given ada's last reply has 3 responses
      When the user runs "shore msg alt 4"
      Then Shore refuses because the reply has only 3 responses

    Scenario: The user chooses a response of an earlier reply
      Given an earlier reply in "Garden" has 2 responses, and ada called a tool in the active one
      And more has been said since
      When the user makes its other response active
      Then the model is sent that response with the next message, and not the tool call
      And everything after the reply stays as it was

    Scenario: An instruction was added after the last reply
      Given ada's last reply has 2 responses, and the user has added an instruction since
      When the user makes the other response active
      Then the instruction is still there after the reply

    Scenario: An edited response keeps its new words
      Given ada's last reply has 2 responses, and the user has edited the active one
      When the user makes the other one active, and then the edited one again
      Then the reply has the words of the edit
